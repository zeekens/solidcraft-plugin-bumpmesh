// SPDX-License-Identifier: AGPL-3.0-only
#![cfg_attr(not(test), no_std)]

use core::{
    mem::{MaybeUninit, size_of},
    slice,
};

const MAX_TRIANGLES: usize = 16_384;
const MAX_VERTICES: usize = 8_192;
const MAX_NODES: usize = 2 * MAX_TRIANGLES;
const CHECK_BUDGET: usize = 2_000_000;
const EPS: f64 = 1e-8;
type Point = [f64; 3];

#[repr(u32)]
#[derive(Clone, Copy, PartialEq, Debug)]
enum Check {
    Clear,
    Intersection,
    Inconclusive,
    Degenerate,
}

#[derive(Clone, Copy)]
struct Bounds {
    min: Point,
    max: Point,
}

impl Bounds {
    fn empty() -> Self {
        Self {
            min: [f64::INFINITY; 3],
            max: [f64::NEG_INFINITY; 3],
        }
    }

    fn include(&mut self, other: Self) {
        for axis in 0..3 {
            self.min[axis] = self.min[axis].min(other.min[axis]);
            self.max[axis] = self.max[axis].max(other.max[axis]);
        }
    }

    fn overlaps(self, other: Self) -> bool {
        (0..3).all(|axis| self.min[axis] <= other.max[axis] && other.min[axis] <= self.max[axis])
    }
}

#[derive(Clone, Copy)]
struct Triangle {
    corners: [u32; 3],
    normal: Point,
    bounds: Bounds,
}

#[derive(Clone, Copy)]
struct Node {
    bounds: Bounds,
    start: usize,
    end: usize,
    children: Option<[usize; 2]>,
}

fn dominant([x, y, z]: Point) -> usize {
    if x.abs() >= y.abs() && x.abs() >= z.abs() {
        0
    } else if y.abs() >= z.abs() {
        1
    } else {
        2
    }
}

fn sub([x, y, z]: Point, [a, b, c]: Point) -> Point {
    [x - a, y - b, z - c]
}
fn dot([x, y, z]: Point, [a, b, c]: Point) -> f64 {
    x * a + y * b + z * c
}
fn cross([x, y, z]: Point, [a, b, c]: Point) -> Point {
    [y * c - z * b, z * a - x * c, x * b - y * a]
}

fn triangle(points: &[Point], corners: [u32; 3]) -> Option<Triangle> {
    let [a, b, c] = corners.map(|index| points[index as usize]);
    let mut bounds = Bounds::empty();
    for point in [a, b, c] {
        bounds.include(Bounds {
            min: point,
            max: point,
        });
    }
    let normal = cross(sub(b, a), sub(c, a));
    let scale = normal[dominant(normal)].abs();
    if scale == 0.0 || !scale.is_finite() {
        return None;
    }
    Some(Triangle {
        corners,
        bounds,
        normal: normal.map(|value| value / scale),
    })
}

fn build(
    triangles: &mut [Triangle],
    nodes: &mut [MaybeUninit<Node>],
    next: &mut usize,
    start: usize,
    end: usize,
) -> usize {
    let id = *next;
    *next += 1;
    let mut bounds = Bounds::empty();
    for face in &triangles[start..end] {
        bounds.include(face.bounds);
    }
    let children = if end - start <= 6 {
        None
    } else {
        let axis = dominant(sub(bounds.max, bounds.min));
        let cut = bounds.min[axis] + bounds.max[axis];
        let mut middle = start;
        for index in start..end {
            let face = triangles[index].bounds;
            if face.min[axis] + face.max[axis] < cut {
                triangles.swap(index, middle);
                middle += 1;
            }
        }
        // Keep the hierarchy bounded even when triangle bounds coincide.
        if (middle - start).min(end - middle) * 8 < end - start {
            middle = (start + end) / 2;
        }
        Some([
            build(triangles, nodes, next, start, middle),
            build(triangles, nodes, next, middle, end),
        ])
    };
    nodes[id].write(Node {
        bounds,
        start,
        end,
        children,
    });
    id
}

fn distances(points: &[Point], from: Triangle, plane: Triangle) -> Point {
    let origin = points[plane.corners[0] as usize];
    from.corners
        .map(|index| dot(plane.normal, sub(points[index as usize], origin)))
}

fn interval(values: Point) -> [f64; 2] {
    [
        values[0].min(values[1]).min(values[2]),
        values[0].max(values[1]).max(values[2]),
    ]
}

fn plane_interval(points: &[Point], corners: [u32; 3], distances: Point, axis: usize) -> [f64; 2] {
    let (mut lo, mut hi) = (f64::INFINITY, f64::NEG_INFINITY);
    for i in 0..3 {
        let j = (i + 1) % 3;
        let (a, b) = (distances[i], distances[j]);
        let mut value = points[corners[i] as usize][axis];
        if a.abs() > EPS {
            if !((a < -EPS && b > EPS) || (a > EPS && b < -EPS)) {
                continue;
            }
            value += (points[corners[j] as usize][axis] - value) * a / (a - b);
        }
        lo = lo.min(value);
        hi = hi.max(value);
    }
    [lo, hi]
}

fn coplanar_overlap(points: &[Point], a: Triangle, b: Triangle) -> bool {
    let axis = dominant(a.normal);
    let (u, v) = ((axis + 1) % 3, (axis + 2) % 3);
    // Positive-area overlap must survive all six projected edge normals.
    for corners in [a.corners, b.corners] {
        for i in 0..3 {
            let start = points[corners[i] as usize];
            let end = points[corners[(i + 1) % 3] as usize];
            let (x, y) = (end[v] - start[v], start[u] - end[u]);
            let project = |corner: u32| {
                let point = points[corner as usize];
                x * (point[u] - start[u]) + y * (point[v] - start[v])
            };
            let [a0, a1] = interval(a.corners.map(project));
            let [b0, b1] = interval(b.corners.map(project));
            let eps = EPS * x.abs().max(y.abs());
            if a0 >= b1 - eps || b0 >= a1 - eps {
                return false;
            }
        }
    }
    true
}

// A near-plane corner can be rounded onto the plane by plane_interval.
// For triangles meeting at one vertex, test the other two corners relative
// to that exact vertex. Only dismiss a crossing when both signs are clear.
fn strictly_on_one_side(points: &[Point], face: Triangle, plane: Triangle, shared: u32) -> bool {
    let vectors = |t: Triangle| {
        let i = if t.corners[0] == shared {
            0
        } else if t.corners[1] == shared {
            1
        } else {
            2
        };
        [1, 2].map(|step| {
            sub(
                points[t.corners[(i + step) % 3] as usize],
                points[shared as usize],
            )
        })
    };
    let [u, v] = vectors(plane);
    let normal = cross(u, v);
    // Bound roundoff by the sum of absolute triple products, before
    // cancellation in the cross and dot products. Uncertain signs stay
    // with the conservative interval result.
    let magnitude = [0, 1, 2].map(|i| {
        let (j, k) = ((i + 1) % 3, (i + 2) % 3);
        (u[j] * v[k]).abs() + (u[k] * v[j]).abs()
    });
    let [a, b] = vectors(face).map(|w| {
        let d = dot(normal, w);
        let error = 16. * f64::EPSILON * dot(magnitude, w.map(f64::abs));
        if d.abs() > error { d } else { 0. }
    });
    (a > 0. && b > 0.) || (a < 0. && b < 0.)
}

fn intersects(points: &[Point], a: Triangle, b: Triangle) -> bool {
    let by_a = distances(points, b, a);
    let [min_a, max_a] = interval(by_a);
    if min_a > EPS || max_a < -EPS {
        return false;
    }
    let by_b = distances(points, a, b);
    let [min_b, max_b] = interval(by_b);
    if min_b > EPS || max_b < -EPS {
        return false;
    }
    if min_a >= -EPS && max_a <= EPS && min_b >= -EPS && max_b <= EPS {
        return coplanar_overlap(points, a, b);
    }
    // Distinct planes sharing a topological edge can only meet along it.
    let mut shared = a.corners.into_iter().filter(|id| b.corners.contains(id));
    let first = shared.next();
    if shared.next().is_some() {
        return false;
    }
    let axis = dominant(cross(a.normal, b.normal));
    let [a0, a1] = plane_interval(points, a.corners, by_b, axis);
    let [b0, b1] = plane_interval(points, b.corners, by_a, axis);
    if a1.min(b1) - a0.max(b0) <= EPS {
        return false;
    }
    if let Some(id) = first {
        return !strictly_on_one_side(points, a, b, id) && !strictly_on_one_side(points, b, a, id);
    }
    true
}

struct Query<'a> {
    points: &'a [Point],
    faces: &'a [Triangle],
    nodes: &'a [Node],
    left: usize,
}

impl Query<'_> {
    fn spend(&mut self) -> Result<(), Check> {
        self.left = self.left.checked_sub(1).ok_or(Check::Inconclusive)?;
        Ok(())
    }

    fn pair(&mut self, i: usize, j: usize) -> Result<(), Check> {
        self.spend()?;
        let (a, b) = (self.faces[i], self.faces[j]);
        if a.bounds.overlaps(b.bounds) && intersects(self.points, a, b) {
            return Err(Check::Intersection);
        }
        Ok(())
    }

    fn between(&mut self, a: Node, b: Node) -> Result<(), Check> {
        self.spend()?;
        if !a.bounds.overlaps(b.bounds) {
            return Ok(());
        }
        match (a.children, b.children) {
            (Some([l, r]), None) => self
                .between(self.nodes[l], b)
                .and_then(|()| self.between(self.nodes[r], b)),
            (Some([l, r]), Some(_)) if a.end - a.start >= b.end - b.start => self
                .between(self.nodes[l], b)
                .and_then(|()| self.between(self.nodes[r], b)),
            (_, Some([l, r])) => self
                .between(a, self.nodes[l])
                .and_then(|()| self.between(a, self.nodes[r])),
            (None, None) => {
                for i in a.start..a.end {
                    for j in b.start..b.end {
                        self.pair(i, j)?;
                    }
                }
                Ok(())
            }
        }
    }

    fn within(&mut self, node: Node) -> Result<(), Check> {
        if let Some([l, r]) = node.children {
            let (a, b) = (self.nodes[l], self.nodes[r]);
            self.within(a)?;
            self.within(b)?;
            self.between(a, b)
        } else {
            for i in node.start..node.end {
                for j in i + 1..node.end {
                    self.pair(i, j)?;
                }
            }
            Ok(())
        }
    }
}

fn validate(
    points: &[Point],
    indices: &[[u32; 3]],
    storage: &mut [MaybeUninit<Triangle>],
    nodes: &mut [MaybeUninit<Node>],
    budget: usize,
) -> Check {
    if indices.is_empty()
        || storage.len() < indices.len()
        || nodes.len() / 2 < indices.len()
        || points.iter().flatten().any(|value| !value.is_finite())
    {
        return Check::Degenerate;
    }
    for (corners, slot) in indices.iter().zip(storage.iter_mut()) {
        if corners.iter().any(|&index| index as usize >= points.len()) {
            return Check::Degenerate;
        }
        let Some(face) = triangle(points, *corners) else {
            return Check::Degenerate;
        };
        slot.write(face);
    }
    // Each face slot has been initialized. A binary tree needs fewer than 2n nodes.
    let faces = unsafe {
        slice::from_raw_parts_mut(storage.as_mut_ptr().cast::<Triangle>(), indices.len())
    };
    let mut used = 0;
    build(faces, nodes, &mut used, 0, indices.len());
    let nodes = unsafe { slice::from_raw_parts(nodes.as_ptr().cast::<Node>(), used) };
    Query {
        points,
        faces,
        nodes,
        left: budget,
    }
    .within(nodes[0])
    .err()
    .unwrap_or(Check::Clear)
}

#[unsafe(no_mangle)]
pub extern "C" fn mesh_workspace_size() -> usize {
    MAX_TRIANGLES * size_of::<Triangle>() + MAX_NODES * size_of::<Node>()
}

/// # Safety
/// `$validate-mesh` in `streams.wat` supplies a readable input of `size` bytes
/// and writable storage of `mesh_workspace_size()` bytes. Both allocations
/// are disjoint, aligned to eight bytes, and separate from the installed stack.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn check_mesh(packet: *const u8, size: usize, workspace: *mut u8) -> u32 {
    if size < 16 || packet.align_offset(8) != 0 || workspace.align_offset(8) != 0 {
        return Check::Degenerate as u32;
    }
    let header = unsafe { slice::from_raw_parts(packet.cast::<u32>(), 4) };
    let vertices = header[1] as usize;
    let triangles = header[2] as usize;
    if vertices > MAX_VERTICES
        || triangles > MAX_TRIANGLES
        || header[0] != 0
        || header[3] != 0
        || size != 16 + vertices * size_of::<Point>() + triangles * size_of::<[u32; 3]>()
    {
        return Check::Degenerate as u32;
    }
    unsafe {
        let points = slice::from_raw_parts(packet.add(16).cast::<Point>(), vertices);
        let indices = slice::from_raw_parts(
            packet
                .add(16 + vertices * size_of::<Point>())
                .cast::<[u32; 3]>(),
            triangles,
        );
        let faces = slice::from_raw_parts_mut(workspace.cast::<MaybeUninit<Triangle>>(), triangles);
        let nodes = slice::from_raw_parts_mut(
            workspace
                .add(MAX_TRIANGLES * size_of::<Triangle>())
                .cast::<MaybeUninit<Node>>(),
            2 * triangles,
        );
        validate(points, indices, faces, nodes, CHECK_BUDGET) as u32
    }
}

#[cfg(all(not(test), target_arch = "wasm32"))]
#[panic_handler]
fn panic(_: &core::panic::PanicInfo<'_>) -> ! {
    core::arch::wasm32::unreachable()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn check(points: &[Point], indices: &[[u32; 3]], budget: usize) -> Check {
        let mut faces = vec![MaybeUninit::uninit(); indices.len()];
        let mut nodes = vec![MaybeUninit::uninit(); 2 * indices.len()];
        validate(points, indices, &mut faces, &mut nodes, budget)
    }

    #[test]
    fn coplanar_contact_differs_from_overlapping_area() {
        let points = [
            [0., 0., 0.],
            [2., 0., 0.],
            [0., 2., 0.],
            [2., 2., 0.],
            [0.5, 0.5, 0.],
        ];
        assert_eq!(check(&points, &[[0, 1, 2], [1, 3, 2]], 2), Check::Clear);
        assert_eq!(
            check(&points, &[[0, 1, 2], [1, 2, 4]], 2),
            Check::Intersection
        );
        assert_eq!(
            check(&points, &[[0, 1, 2], [1, 3, 2]], 0),
            Check::Inconclusive
        );
    }

    #[test]
    fn triangles_sharing_a_vertex_can_still_cross() {
        let points = [
            [0., 0., 0.],
            [2., 0., 0.],
            [0., 2., 0.],
            [1., 0.5, -1.],
            [1., 0.5, 1.],
            [-1., 1., 1.],
        ];
        assert_eq!(
            check(&points, &[[0, 1, 2], [0, 3, 4]], 2),
            Check::Intersection
        );
        assert_eq!(check(&points, &[[0, 1, 2], [0, 4, 5]], 2), Check::Clear);
    }

    #[test]
    fn near_plane_vertex_is_not_a_crossing() {
        let mut points = [
            [0., 0., 0.],
            [1., 0., 0.],
            [0., 1., 0.],
            [0.25, 0.25, 0.8 * EPS],
            [0.75, 0.1, 2. * EPS],
        ];
        let pair = [[0, 1, 2], [0, 3, 4]];
        assert_eq!(check(&points, &pair, 2), Check::Clear);
        assert_eq!(check(&points, &[[4, 3, 0], [1, 0, 2]], 2), Check::Clear);
        points[3][2] *= -1.;
        assert_eq!(check(&points, &pair, 2), Check::Intersection);
        points[3][2] = 0.;
        assert_eq!(check(&points, &pair, 2), Check::Intersection);
    }

    #[test]
    fn refuses_undersized_workspace() {
        let points = [[0., 0., 0.], [1., 0., 0.], [0., 1., 0.]];
        let indices = [[0, 1, 2]];
        let mut faces = [MaybeUninit::uninit(); 1];
        let mut nodes = [MaybeUninit::uninit(); 2];
        assert_eq!(
            validate(&points, &indices, &mut [], &mut nodes, 2),
            Check::Degenerate
        );
        assert_eq!(
            validate(&points, &indices, &mut faces, &mut [], 2),
            Check::Degenerate
        );
    }
}
