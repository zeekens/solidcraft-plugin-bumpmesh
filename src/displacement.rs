use std::collections::{BTreeMap, BTreeSet};
use std::f64::consts::TAU;

use crate::{
    outline_wrap::{OutlineWrap, cap_weight},
    pattern::Pattern,
};

const MAX_VERTICES: usize = 8_192;
const MAX_TRIANGLES: usize = 16_384;
const MAX_REFINEMENT_ROUNDS: usize = 32;

type Edge = (u32, u32);

#[derive(Debug, PartialEq)]
pub(crate) struct IndexedMesh {
    pub positions: Vec<[f64; 3]>,
    pub triangles: Vec<[u32; 3]>,
}

pub(crate) struct Options {
    pub pattern: Pattern,
    pub projection: Projection,
    pub scale_mm: f64,
    pub depth_mm: f64,
    pub resolution_mm: f64,
}

#[derive(Clone, Copy, Default)]
#[cfg_attr(target_arch = "wasm32", derive(serde::Deserialize))]
#[cfg_attr(target_arch = "wasm32", serde(rename_all = "kebab-case"))]
pub(crate) enum Projection {
    #[default]
    Top,
    Cylindrical,
    OutlineWrap,
    Triplanar,
}

enum Mapping {
    Top {
        z: f64,
        origin: [f64; 2],
    },
    Cylindrical {
        center: [f64; 2],
        base: f64,
        repeats: f64,
        tile_width: f64,
    },
    OutlineWrap {
        outline: OutlineWrap,
        repeats: f64,
        tile_width: f64,
    },
    Triplanar {
        origin: [f64; 3],
    },
}

impl Mapping {
    fn new(mesh: &IndexedMesh, options: &Options) -> Result<Self, String> {
        let mut min = mesh.positions[0];
        let mut max = min;
        for &point in &mesh.positions[1..] {
            for axis in 0..3 {
                min[axis] = min[axis].min(point[axis]);
                max[axis] = max[axis].max(point[axis]);
            }
        }
        match options.projection {
            Projection::Top => {
                let z = max[2];
                let origin = mesh
                    .triangles
                    .iter()
                    .filter_map(|&face| {
                        let [a, b, c] = points(&mesh.positions, face);
                        (normal(a, b, c)[2] > 0.0 && [a, b, c].iter().all(|p| p[2] == z))
                            .then(|| [a[0].min(b[0]).min(c[0]), a[1].min(b[1]).min(c[1])])
                    })
                    .fold([f64::INFINITY; 2], |[x, y], p| [x.min(p[0]), y.min(p[1])]);
                Ok(Self::Top { z, origin })
            }
            Projection::Cylindrical => {
                let center = [min[0].midpoint(max[0]), min[1].midpoint(max[1])];
                let radius = mesh
                    .positions
                    .iter()
                    .map(|p| (p[0] - center[0]).hypot(p[1] - center[1]))
                    .fold(0.0, f64::max);
                let circumference = TAU * radius;
                let repeats = (circumference / options.scale_mm).round().max(1.0);
                let tile_width = circumference / repeats;
                if !tile_width.is_finite() || tile_width <= 0.0 {
                    return Err(
                        "The body and spacing do not define a usable cylindrical wrap".into(),
                    );
                }
                Ok(Self::Cylindrical {
                    center,
                    base: min[2],
                    repeats,
                    tile_width,
                })
            }
            Projection::OutlineWrap => {
                let outline = OutlineWrap::build(mesh)?;
                let repeats = outline.repeats(options.scale_mm);
                let tile_width = outline.mean_length / repeats;
                if tile_width <= 0.0 || !tile_width.is_finite() {
                    return Err("The body and spacing do not define a usable outline wrap".into());
                }
                Ok(Self::OutlineWrap {
                    outline,
                    repeats,
                    tile_width,
                })
            }
            Projection::Triplanar => Ok(Self::Triplanar { origin: min }),
        }
    }

    fn samples(&self, options: &Options) -> f64 {
        let tile = match self {
            Self::Cylindrical { tile_width, .. } | Self::OutlineWrap { tile_width, .. } => {
                tile_width.min(options.scale_mm)
            }
            _ => options.scale_mm,
        };
        options
            .resolution_mm
            .min(tile / options.pattern.samples_per_repeat())
    }

    fn covers(&self, [a, b, c]: [[f64; 3]; 3]) -> bool {
        let n = normal(a, b, c);
        match *self {
            Self::Top { z, .. } => n[2] > 0.0 && [a, b, c].iter().all(|p| p[2] == z),
            Self::Cylindrical { center, .. } => {
                // Leave caps and inward-facing walls alone. The angular map is for
                // near-vertical exterior surfaces around the body's local Z axis.
                let Some(n) = unit(n) else { return false };
                let [x, y] = std::array::from_fn(|i| a[i] / 3.0 + b[i] / 3.0 + c[i] / 3.0);
                let radial = [x - center[0], y - center[1], 0.0];
                n[2].abs() < 0.5 && unit(radial).is_some_and(|radial| dot(n, radial) > 0.25)
            }
            Self::OutlineWrap { ref outline, .. } => {
                let Some(n) = unit(n) else { return false };
                let [x, y] = std::array::from_fn(|i| a[i] / 3.0 + b[i] / 3.0 + c[i] / 3.0);
                let [cx, cy] = outline.center;
                cap_weight(n[2]) < 1.0 && dot(n, [x - cx, y - cy, 0.0]) > 0.0
            }
            Self::Triplanar { origin, .. } => {
                // Leave a flat build-plate face untouched when one is present.
                !(n[2] < 0.0 && [a, b, c].iter().all(|p| p[2] == origin[2]))
            }
        }
    }

    fn displace_vertex(
        &self,
        point: [f64; 3],
        surface_normal: [f64; 3],
        options: &Options,
    ) -> Option<[f64; 3]> {
        let scale = options.scale_mm;
        let pattern = options.pattern;
        let (direction, amount) = match *self {
            Self::Top { origin, .. } => (
                [0.0, 0.0, 1.0],
                pattern.height(
                    phase(point[0], origin[0], scale),
                    phase(point[1], origin[1], scale),
                ),
            ),
            Self::Cylindrical {
                center,
                base,
                repeats,
                ..
            } => {
                let [x, y] = [point[0] - center[0], point[1] - center[1]];
                let direction = unit([x, y, 0.0])?;
                let u = y.atan2(x) / TAU * repeats;
                (direction, pattern.height(u, phase(point[2], base, scale)))
            }
            Self::OutlineWrap {
                ref outline,
                repeats,
                ..
            } => {
                let direction = unit(surface_normal)?;
                let [share, rise] = outline.place(point);
                // BumpMesh's side mapping with equal U and V spacing and zero rotation/offset.
                // The prototype keeps caps smooth and tapers the side relief toward them.
                let weight = 1.0 - cap_weight(direction[2]);
                (
                    direction,
                    weight * pattern.height(share * repeats, rise * repeats),
                )
            }
            Self::Triplanar { origin } => {
                let direction = unit(surface_normal)?;
                let [x, y, z] = std::array::from_fn(|i| phase(point[i], origin[i], scale));
                let weights = direction.map(|axis| axis.powi(4));
                let heights = [
                    pattern.height(y, z),
                    pattern.height(x, z),
                    pattern.height(x, y),
                ];
                (
                    direction,
                    dot(weights, heights) / weights.iter().sum::<f64>(),
                )
            }
        };
        let height = (amount.clamp(0.0, 1.0)) * options.depth_mm;
        Some(std::array::from_fn(|i| point[i] + direction[i] * height))
    }
}

#[derive(Clone, Copy)]
struct Triangle {
    vertices: [u32; 3],
    textured: bool,
}

/// Bake relief into an indexed mesh in component-local millimetres.
/// Refined edges share their midpoint with both faces, and vertices along a
/// masked boundary are fixed.
pub(crate) fn displace(mesh: IndexedMesh, options: Options) -> Result<IndexedMesh, String> {
    if !options.scale_mm.is_finite() || options.scale_mm <= 0.0 {
        return Err("Texture scale must be finite and greater than zero".into());
    }
    if !options.depth_mm.is_finite() || options.depth_mm < 0.0 {
        return Err("Texture depth must be finite and at least zero".into());
    }
    if !options.resolution_mm.is_finite() || options.resolution_mm <= 0.0 {
        return Err("Mesh resolution must be finite and greater than zero".into());
    }
    validate_mesh(&mesh)?;
    if options.depth_mm == 0.0 {
        return Ok(mesh);
    }

    let mapping = Mapping::new(&mesh, &options)?;
    let target_edge = mapping.samples(&options);
    if target_edge == 0.0 {
        return Err("Texture scale is too small to sample".into());
    }
    let mut positions = mesh.positions;
    let faces: Vec<_> = mesh
        .triangles
        .into_iter()
        .map(|vertices| {
            let textured = mapping.covers(points(&positions, vertices));
            Triangle { vertices, textured }
        })
        .collect();
    let textured_count = faces.iter().filter(|face| face.textured).count();
    if textured_count == 0 {
        return Err(match options.projection {
            Projection::Top => "Select a closed body with an upward-facing flat top surface",
            Projection::Cylindrical => {
                "Cylindrical wrap needs an exterior wall around the local Z axis"
            }
            Projection::OutlineWrap => {
                "Outline wrap needs an exterior wall around the local Z axis"
            }
            Projection::Triplanar => "No surface is available for triplanar projection",
        }
        .into());
    }

    // Keep an interior sample even on a single top triangle with a pinned rim.
    let triangles = if let Mapping::Top { z, .. } = mapping {
        seed_top(&mut positions, faces, textured_count, z)?
    } else {
        faces
    };
    let triangles = refine(&mut positions, triangles, target_edge)?;
    bake_relief(&mut positions, &triangles, &mapping, &options)?;
    let result = IndexedMesh {
        positions,
        triangles: triangles.into_iter().map(|face| face.vertices).collect(),
    };
    validate_mesh(&result)?;
    Ok(result)
}

fn seed_top(
    positions: &mut Vec<[f64; 3]>,
    faces: Vec<Triangle>,
    count: usize,
    z: f64,
) -> Result<Vec<Triangle>, String> {
    check_budget(positions.len() + count, faces.len() + 2 * count)?;
    let mut triangles = Vec::with_capacity(faces.len() + 2 * count);
    for face in faces {
        if face.textured {
            let [a, b, c] = face.vertices;
            let [pa, pb, pc] = points(positions, face.vertices);
            let center = [
                pa[0] + (pb[0] - pa[0]) / 3.0 + (pc[0] - pa[0]) / 3.0,
                pa[1] + (pb[1] - pa[1]) / 3.0 + (pc[1] - pa[1]) / 3.0,
                z,
            ];
            let i = positions.len() as u32;
            positions.push(center);
            for vertices in [[a, b, i], [b, c, i], [c, a, i]] {
                triangles.push(Triangle {
                    vertices,
                    textured: true,
                });
            }
        } else {
            triangles.push(face);
        }
    }

    Ok(triangles)
}

fn check_budget(vertices: usize, triangles: usize) -> Result<(), String> {
    if vertices > MAX_VERTICES || triangles > MAX_TRIANGLES {
        return Err(format!(
            "Mesh exceeds the prototype limit of {MAX_VERTICES} vertices and {MAX_TRIANGLES} triangles. Increase texture scale or use a coarser resolution"
        ));
    }
    Ok(())
}

fn validate_mesh(mesh: &IndexedMesh) -> Result<(), String> {
    check_budget(mesh.positions.len(), mesh.triangles.len())?;
    if mesh.positions.is_empty() || mesh.triangles.is_empty() {
        return Err("The selected body has no mesh".into());
    }
    let mut shared_positions = BTreeSet::new();
    for point in &mesh.positions {
        if !point.iter().all(|value| value.is_finite()) {
            return Err("Mesh positions must be finite".into());
        }
        if !shared_positions.insert(point.map(|value| (value + 0.0).to_bits())) {
            return Err("The mesh must share indices for coincident vertices".into());
        }
    }

    let mut edges = BTreeMap::new();
    // At every manifold vertex, oriented triangles form one cycle of neighbors.
    let mut fans = vec![Vec::new(); mesh.positions.len()];
    for &face in &mesh.triangles {
        if face
            .iter()
            .any(|&vertex| vertex as usize >= mesh.positions.len())
        {
            return Err("Mesh triangle index is out of bounds".into());
        }
        let [a, b, c] = points(&mesh.positions, face);
        let n = normal(a, b, c);
        if !n.iter().all(|value| value.is_finite()) || n == [0.0; 3] {
            return Err("The mesh contains a degenerate triangle".into());
        }
        for i in 0..3 {
            let a = face[i];
            let b = face[(i + 1) % 3];
            let c = face[(i + 2) % 3];
            fans[a as usize].push((b, c));
            let direction = a < b;
            match edges.entry(edge(a, b)) {
                std::collections::btree_map::Entry::Vacant(slot) => {
                    slot.insert(Some(direction));
                }
                std::collections::btree_map::Entry::Occupied(mut slot) => {
                    if *slot.get() != Some(!direction) {
                        return Err(
                            "The mesh has a non-manifold edge or inconsistent winding".into()
                        );
                    }
                    slot.insert(None);
                }
            }
        }
    }
    if edges.values().any(Option::is_some) {
        return Err("The mesh is open. Close the body before applying texture".into());
    }
    for fan in &mut fans {
        fan.sort_unstable_by_key(|pair| pair.0);
        let Some(&(first, _)) = fan.first() else {
            return Err("The mesh has an unused vertex".into());
        };
        let mut next = first;
        for step in 0..fan.len() {
            let index = fan
                .binary_search_by_key(&next, |pair| pair.0)
                .map_err(|_| "The mesh has a non-manifold vertex")?;
            next = fan[index].1;
            if next == first && step + 1 < fan.len() {
                return Err("The mesh has a non-manifold vertex".into());
            }
        }
        if next != first {
            return Err("The mesh has a non-manifold vertex".into());
        }
    }
    Ok(())
}

fn refine(
    positions: &mut Vec<[f64; 3]>,
    mut triangles: Vec<Triangle>,
    target_edge: f64,
) -> Result<Vec<Triangle>, String> {
    for _ in 0..MAX_REFINEMENT_ROUNDS {
        let mut split_edges = BTreeMap::new();
        for face in triangles.iter().filter(|face| face.textured) {
            for (a, b) in face_edges(face.vertices) {
                let [ax, ay, az] = positions[a as usize];
                let [bx, by, bz] = positions[b as usize];
                if (ax - bx).hypot(ay - by).hypot(az - bz) > target_edge {
                    split_edges.insert((a, b), 0);
                }
            }
        }
        if split_edges.is_empty() {
            return Ok(triangles);
        }

        // Every edge has two faces. Splitting one edge adds one triangle on
        // each side, even when two or three edges on a face are split together.
        let new_count = triangles.len() + 2 * split_edges.len();
        check_budget(positions.len() + split_edges.len(), new_count)?;
        for (&(a, b), index) in &mut split_edges {
            let a = positions[a as usize];
            let b = positions[b as usize];
            *index = positions.len() as u32;
            positions.push(std::array::from_fn(|i| a[i].midpoint(b[i])));
        }
        let mut next = Vec::with_capacity(new_count);
        for face in triangles {
            let splits = face_edges(face.vertices).map(|key| split_edges.get(&key).copied());
            split_face(face, splits, &mut next);
        }
        triangles = next;
    }
    Err("Mesh refinement did not converge. Use a larger texture scale or coarser resolution".into())
}

fn split_face(face: Triangle, splits: [Option<u32>; 3], output: &mut Vec<Triangle>) {
    let mut add = |vertices| {
        output.push(Triangle {
            vertices,
            textured: face.textured,
        })
    };
    let mut vertices = face.vertices;
    let mut splits = splits;
    match splits.iter().flatten().count() {
        0 => add(vertices),
        1 => {
            let start = splits.iter().position(Option::is_some).unwrap();
            vertices.rotate_left(start);
            let [a, b, c] = vertices;
            let ab = splits[start].unwrap();
            add([a, ab, c]);
            add([ab, b, c]);
        }
        2 => {
            let start = (splits.iter().position(Option::is_none).unwrap() + 1) % 3;
            vertices.rotate_left(start);
            splits.rotate_left(start);
            let [a, b, c] = vertices;
            let ab = splits[0].unwrap();
            let bc = splits[1].unwrap();
            add([b, bc, ab]);
            add([a, ab, c]);
            add([ab, bc, c]);
        }
        3 => {
            let [a, b, c] = vertices;
            let [ab, bc, ca] = splits.map(Option::unwrap);
            add([a, ab, ca]);
            add([ab, b, bc]);
            add([ca, bc, c]);
            add([ab, bc, ca]);
        }
        _ => unreachable!("a triangle has three edges"),
    }
}

fn bake_relief(
    positions: &mut [[f64; 3]],
    triangles: &[Triangle],
    mapping: &Mapping,
    options: &Options,
) -> Result<(), String> {
    const TEXTURED: u8 = 1;
    const OTHER: u8 = 2;
    let mut face_use = vec![0; positions.len()];
    let mut surface_normals = vec![[0.0; 3]; positions.len()];
    let mut face_normals = Vec::with_capacity(triangles.len());
    for (index, face) in triangles.iter().enumerate() {
        let mask = if face.textured { TEXTURED } else { OTHER };
        for vertex in face.vertices {
            face_use[vertex as usize] |= mask;
        }
        let [a, b, c] = points(positions, face.vertices);
        let direction = unit(normal(a, b, c))
            .ok_or_else(|| format!("Refinement produced a degenerate triangle at index {index}"))?;
        face_normals.push(direction);
        if face.textured
            && matches!(
                mapping,
                Mapping::Triplanar { .. } | Mapping::OutlineWrap { .. }
            )
        {
            let corners = [a, b, c];
            for (slot, &vertex) in face.vertices.iter().enumerate() {
                let corner = corners[slot];
                let left = corners[(slot + 1) % 3];
                let right = corners[(slot + 2) % 3];
                let a = std::array::from_fn(|i| left[i] - corner[i]);
                let b = std::array::from_fn(|i| right[i] - corner[i]);
                let angle = length(normal(corner, left, right)).atan2(dot(a, b));
                for (sum, component) in surface_normals[vertex as usize].iter_mut().zip(direction) {
                    *sum += component * angle;
                }
            }
        }
    }
    let mut changed = false;
    for ((point, mask), surface_normal) in positions.iter_mut().zip(face_use).zip(surface_normals) {
        if mask == TEXTURED {
            let displaced = mapping.displace_vertex(*point, surface_normal, options)
                .filter(|p| p.iter().all(|v| v.is_finite()))
                .ok_or("The projection could not calculate a finite displacement direction on this surface")?;
            changed |= displaced != *point;
            *point = displaced;
        }
    }
    if !changed {
        return Err("The requested scale and depth produced no measurable relief".into());
    }
    for (face, previous) in triangles.iter().zip(face_normals) {
        let [a, b, c] = points(positions, face.vertices);
        if unit(normal(a, b, c)).is_none_or(|displaced| dot(previous, displaced) <= 0.0) {
            return Err("The relief folds the source surface. Reduce the texture depth".into());
        }
    }
    Ok(())
}

fn phase(coordinate: f64, origin: f64, scale: f64) -> f64 {
    (coordinate.rem_euclid(scale) - origin.rem_euclid(scale)).rem_euclid(scale) / scale
}

fn length([x, y, z]: [f64; 3]) -> f64 {
    x.hypot(y).hypot(z)
}

fn dot(a: [f64; 3], b: [f64; 3]) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

fn unit(vector: [f64; 3]) -> Option<[f64; 3]> {
    let magnitude = length(vector);
    (magnitude.is_finite() && magnitude > 0.0).then(|| vector.map(|v| v / magnitude))
}

fn points(positions: &[[f64; 3]], indices: [u32; 3]) -> [[f64; 3]; 3] {
    indices.map(|i| positions[i as usize])
}

pub(crate) fn normal(a: [f64; 3], b: [f64; 3], c: [f64; 3]) -> [f64; 3] {
    let [ux, uy, uz] = std::array::from_fn(|i| b[i] - a[i]);
    let [vx, vy, vz] = std::array::from_fn(|i| c[i] - a[i]);
    [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx]
}

fn face_edges([a, b, c]: [u32; 3]) -> [Edge; 3] {
    [edge(a, b), edge(b, c), edge(c, a)]
}

fn edge(a: u32, b: u32) -> Edge {
    (a.min(b), a.max(b))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn block() -> IndexedMesh {
        IndexedMesh {
            positions: vec![
                [0.0, 0.0, 0.0],
                [20.0, 0.0, 0.0],
                [20.0, 15.0, 0.0],
                [0.0, 15.0, 0.0],
                [0.0, 0.0, 8.0],
                [20.0, 0.0, 8.0],
                [20.0, 15.0, 8.0],
                [0.0, 15.0, 8.0],
            ],
            triangles: vec![
                [0, 2, 1],
                [0, 3, 2],
                [4, 5, 6],
                [4, 6, 7],
                [0, 1, 5],
                [0, 5, 4],
                [1, 2, 6],
                [1, 6, 5],
                [2, 3, 7],
                [2, 7, 6],
                [3, 0, 4],
                [3, 4, 7],
            ],
        }
    }

    fn cylinder() -> IndexedMesh {
        const SEGMENTS: u32 = 24;
        let mut positions = Vec::new();
        for z in [0.0, 8.0] {
            for segment in 0..SEGMENTS {
                let angle = TAU * f64::from(segment) / f64::from(SEGMENTS);
                positions.push([6.0 * angle.cos(), 6.0 * angle.sin(), z]);
            }
        }
        positions.extend([[0.0, 0.0, 0.0], [0.0, 0.0, 8.0]]);
        let mut triangles = Vec::new();
        for i in 0..SEGMENTS {
            let j = (i + 1) % SEGMENTS;
            triangles.extend([
                [i, j, j + SEGMENTS],
                [i, j + SEGMENTS, i + SEGMENTS],
                [2 * SEGMENTS, j, i],
                [2 * SEGMENTS + 1, i + SEGMENTS, j + SEGMENTS],
            ]);
        }
        IndexedMesh {
            positions,
            triangles,
        }
    }

    fn options(depth_mm: f64) -> Options {
        Options {
            pattern: Pattern::Ribs,
            projection: Projection::Top,
            scale_mm: 4.0,
            depth_mm,
            resolution_mm: 1.0,
        }
    }

    #[test]
    fn relief_keeps_a_closed_mesh_with_an_unmoved_perimeter() {
        let result = displace(block(), options(0.25)).unwrap();
        assert_eq!(result, displace(block(), options(0.25)).unwrap());
        assert!(result.triangles.len() > 12);
        let max_z = result
            .positions
            .iter()
            .map(|p| p[2])
            .fold(f64::NEG_INFINITY, f64::max);
        assert!((max_z - 8.25).abs() < 1e-8, "maximum top height {max_z}");
        assert!(
            result
                .positions
                .iter()
                .all(|[x, y, z]| *z <= 8.0 || (0.0 < *x && *x < 20.0 && 0.0 < *y && *y < 15.0))
        );
        assert_eq!(&result.positions[..8], block().positions.as_slice());
        validate_mesh(&result).unwrap();
    }

    #[test]
    fn zero_depth_returns_the_original_mesh() {
        assert_eq!(displace(block(), options(0.0)).unwrap(), block());
    }

    #[test]
    fn cylindrical_wrap_adds_relief_around_all_sides_with_fixed_caps() {
        let parameters = Options {
            projection: Projection::Cylindrical,
            pattern: Pattern::RoundedBumps,
            scale_mm: 7.5,
            ..options(0.25)
        };
        let source = cylinder();
        let mapping = Mapping::new(&source, &parameters).unwrap();
        let seam = [-1e-10, 1e-10].map(|y| {
            mapping
                .displace_vertex([-6.0, y, 3.0], [0.0; 3], &parameters)
                .unwrap()[0]
        });
        assert!((seam[0] - seam[1]).abs() < 1e-8);
        assert!(seam[0] < -6.1);

        let result = displace(cylinder(), parameters).unwrap();
        assert_eq!(
            &result.positions[..source.positions.len()],
            &source.positions
        );
        let mut wrapped = [false; 4];
        for [x, y, z] in result.positions {
            if x.hypot(y) > 6.05 {
                assert!(0.0 < z && z < 8.0);
                wrapped[usize::from(x > 0.0) + 2 * usize::from(y > 0.0)] = true;
            }
        }
        assert!(wrapped.into_iter().all(|side| side));
    }

    #[test]
    fn triplanar_relief_moves_outward_and_preserves_a_flat_base() {
        let result = displace(
            cylinder(),
            Options {
                projection: Projection::Triplanar,
                pattern: Pattern::Bricks,
                scale_mm: 6.0,
                ..options(0.20)
            },
        )
        .unwrap();
        let mut raised_top = false;
        let mut raised_side = false;
        for [x, y, z] in result.positions {
            assert!(z >= 0.0);
            assert!(z != 0.0 || x.hypot(y) <= 6.0 + 1e-8);
            raised_top |= z > 8.1;
            raised_side |= z < 7.0 && x.hypot(y) > 6.1;
        }
        assert!(raised_top && raised_side);
    }

    #[test]
    fn single_top_triangle_has_an_interior_sample_at_coarse_resolution() {
        let body = IndexedMesh {
            positions: vec![
                [0.0, 0.0, 2.0],
                [3.0, 0.0, 2.0],
                [0.0, 2.0, 2.0],
                [0.0, 0.0, 0.0],
            ],
            triangles: vec![[0, 1, 2], [0, 3, 1], [1, 3, 2], [2, 3, 0]],
        };
        let result = displace(
            body,
            Options {
                scale_mm: 16.0,
                resolution_mm: 4.0,
                ..options(0.25)
            },
        )
        .unwrap();
        assert_eq!(result.positions.len(), 5);
        assert!(result.positions[4][2] > 2.0);
        assert_eq!(&result.triangles[3..], &[[0, 3, 1], [1, 3, 2], [2, 3, 0]]);
    }

    #[test]
    fn rejects_open_and_inconsistently_wound_meshes() {
        let mut open = block();
        open.triangles.pop();
        assert!(displace(open, options(0.25)).unwrap_err().contains("open"));
        let mut mismatched = block();
        mismatched.triangles[0].swap(1, 2);
        assert!(
            displace(mismatched, options(0.25))
                .unwrap_err()
                .contains("winding")
        );
    }

    #[test]
    fn rejects_degenerate_geometry_and_over_budget_refinement() {
        let mut degenerate = block();
        degenerate.triangles[0][1] = degenerate.triangles[0][0];
        assert!(
            displace(degenerate, options(0.25))
                .unwrap_err()
                .contains("degenerate")
        );
        let fine = Options {
            resolution_mm: 0.0001,
            ..options(0.25)
        };
        assert!(
            displace(block(), fine)
                .unwrap_err()
                .contains("prototype limit")
        );
    }
}
