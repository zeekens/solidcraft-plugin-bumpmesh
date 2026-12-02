use std::collections::{BTreeMap, BTreeSet};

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
    pub scale_mm: f64,
    pub depth_mm: f64,
    pub resolution_mm: f64,
}

#[derive(Clone, Copy)]
struct Triangle {
    vertices: [u32; 3],
    textured: bool,
}

/// Bake raised sinusoidal ribs in the X direction onto the uppermost +Z plane.
/// The geometry uses component-local millimetres. Refined edges share their
/// midpoint with both faces, and vertices along the texture boundary are fixed.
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

    // Sample at least four times per wavelength, even with a coarse mesh setting.
    let target_edge = options.resolution_mm.min(options.scale_mm / 4.0);
    if target_edge == 0.0 {
        return Err("Texture scale is too small to sample".into());
    }
    let mut positions = mesh.positions;
    let top_z = positions
        .iter()
        .map(|p| p[2])
        .fold(f64::NEG_INFINITY, f64::max);
    if !(top_z + options.depth_mm).is_finite() {
        return Err("Texture depth exceeds the coordinate range".into());
    }
    let faces: Vec<_> = mesh
        .triangles
        .into_iter()
        .map(|vertices| {
            let [a, b, c] = points(&positions, vertices);
            let textured = [a, b, c].iter().all(|p| p[2] == top_z) && normal(a, b, c)[2] > 0.0;
            Triangle { vertices, textured }
        })
        .collect();
    let top_faces = faces.iter().filter(|face| face.textured).count();
    if top_faces == 0 {
        return Err("Select a closed body with an upward-facing flat top surface".into());
    }

    // Seed each selected face with an interior vertex, including when the region
    // is a single triangle. Its original edges stay intact until refinement.
    check_budget(positions.len() + top_faces, faces.len() + 2 * top_faces)?;
    let mut triangles = Vec::with_capacity(faces.len() + 2 * top_faces);
    for face in faces {
        if face.textured {
            let [a, b, c] = face.vertices;
            let [pa, pb, pc] = points(&positions, face.vertices);
            let center = [
                pa[0] + (pb[0] - pa[0]) / 3.0 + (pc[0] - pa[0]) / 3.0,
                pa[1] + (pb[1] - pa[1]) / 3.0 + (pc[1] - pa[1]) / 3.0,
                top_z,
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

    let triangles = refine(&mut positions, triangles, target_edge)?;
    bake_ribs(&mut positions, &triangles, &options)?;
    let result = IndexedMesh {
        positions,
        triangles: triangles.into_iter().map(|face| face.vertices).collect(),
    };
    validate_mesh(&result)?;
    Ok(result)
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
                let [ax, ay, _] = positions[a as usize];
                let [bx, by, _] = positions[b as usize];
                if (ax - bx).hypot(ay - by) > target_edge {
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

fn bake_ribs(
    positions: &mut [[f64; 3]],
    triangles: &[Triangle],
    options: &Options,
) -> Result<(), String> {
    const TOP: u8 = 1;
    const OTHER: u8 = 2;
    let mut face_use = vec![0; positions.len()];
    for face in triangles {
        let mask = if face.textured { TOP } else { OTHER };
        for vertex in face.vertices {
            face_use[vertex as usize] |= mask;
        }
    }
    let origin_x = positions
        .iter()
        .zip(&face_use)
        .filter(|&(_, &mask)| mask & TOP != 0)
        .map(|(point, _)| point[0])
        .fold(f64::INFINITY, f64::min);
    let origin_phase = origin_x.rem_euclid(options.scale_mm);
    let mut changed = false;
    for (point, mask) in positions.iter_mut().zip(face_use) {
        if mask == TOP {
            let x_phase = point[0].rem_euclid(options.scale_mm);
            let phase = (x_phase - origin_phase).rem_euclid(options.scale_mm) / options.scale_mm;
            let weight = (1.0 - (phase * std::f64::consts::TAU).cos()) / 2.0;
            let lift = options.depth_mm * weight;
            let z = point[2] + lift;
            changed |= z > point[2];
            point[2] = z;
        }
    }
    if !changed {
        return Err("The requested scale and depth produced no measurable relief".into());
    }
    Ok(())
}

fn points(positions: &[[f64; 3]], indices: [u32; 3]) -> [[f64; 3]; 3] {
    indices.map(|i| positions[i as usize])
}

fn normal(a: [f64; 3], b: [f64; 3], c: [f64; 3]) -> [f64; 3] {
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

    fn options(depth_mm: f64) -> Options {
        Options {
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
                depth_mm: 0.25,
                resolution_mm: 4.0,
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
