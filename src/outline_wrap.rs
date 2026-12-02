// Copyright (c) 2026 CNCKitchen (Stefan Hermann) and contributors
// SPDX-License-Identifier: AGPL-3.0-only
// Rust port of js/outlineWrap.js and the side mapping in js/mapping.js, from
// CNCKitchen/stlTexturizer at a2f8db6af96ecbec21e5861ccba673519f91b59e.
// Modified for SolidCraft on 2026-12-02.

use std::collections::BTreeMap;
use std::f64::consts::{FRAC_PI_2, PI, TAU};

use crate::displacement::{IndexedMesh, normal};

const WELD_QUANT: f64 = 1e5;
const CUT_STEP_MM: f64 = 0.5;
const FOLD_MM: f64 = 2.0;
const POCKET_MM: f64 = 2.0;
const CAP_RUN_MM: f64 = 2.0;
const CAP_FLAT_DEG: f64 = 20.0;
const CAP_WRAP_DEG: f64 = 30.0;
const SEAM: f64 = -FRAC_PI_2;

// Bound table generation inside SolidCraft's guest memory and fuel budget.
const MAX_CUTS: usize = 512;
const MAX_SEGMENTS: usize = 60_000;

type Point = [f64; 2];
type Edge = [usize; 2];

pub(crate) struct OutlineWrap {
    pub(crate) center: Point,
    pub(crate) mean_length: f64,
    cuts: Vec<Cut>,
}

struct Cut {
    z: f64,
    rise: f64,
    table: Vec<Sample>,
}

#[derive(Clone, Copy)]
struct Sample {
    angle: f64,
    distance: f64,
    point: Point,
}

#[derive(Clone, Copy)]
struct End {
    edge: Edge,
    point: Point,
}

struct Segment {
    start: End,
    end: End,
    cap: bool,
}

impl OutlineWrap {
    pub(crate) fn build(mesh: &IndexedMesh) -> Result<Self, String> {
        // Upstream quantizes its triangle soup before cutting it. Preserve its
        // 10 nm grid and first-corner ordering with indexed input.
        let mut keys = BTreeMap::new();
        let mut vertices = Vec::new();
        let mut remapped = vec![None; mesh.positions.len()];
        let triangles: Vec<_> = mesh
            .triangles
            .iter()
            .map(|face| {
                face.map(|id| {
                    *remapped[id as usize].get_or_insert_with(|| {
                        let point = mesh.positions[id as usize];
                        let key = point.map(weld_coordinate);
                        *keys.entry(key).or_insert_with(|| {
                            vertices.push(point);
                            vertices.len() - 1
                        })
                    })
                })
            })
            .collect();
        let mut min = vertices[0];
        let mut max = min;
        for &point in &vertices[1..] {
            for axis in 0..3 {
                min[axis] = min[axis].min(point[axis]);
                max[axis] = max[axis].max(point[axis]);
            }
        }
        let center = [min[0].midpoint(max[0]), min[1].midpoint(max[1])];
        let range = max[2] - min[2];
        let count = (range / CUT_STEP_MM).ceil().max(1.0) as usize;
        if count > MAX_CUTS {
            return Err(format!(
                "Outline wrap supports up to {} mm along local Z in this prototype",
                MAX_CUTS as f64 * CUT_STEP_MM
            ));
        }
        if range <= 0.0 {
            return Err("Outline wrap needs an outline across local Z".into());
        }
        let step = range / count as f64;
        let heights: Vec<_> = (0..count)
            .map(|i| min[2] + (i as f64 + 0.5) * step)
            .collect();
        let segments = slice(&vertices, &triangles, &heights, step)?;

        let mut cuts: Vec<Cut> = Vec::new();
        for (height, segments) in heights.into_iter().zip(segments) {
            let Some((ring, cap_run)) = largest_loop(&segments) else {
                continue;
            };
            if cap_run > CAP_RUN_MM {
                continue;
            }
            match cut_table(height, &ring, center) {
                Ok(mut cut) => {
                    let length = cut.length();
                    cut.rise = cuts.last().map_or_else(
                        || (height - min[2]) / length,
                        |previous| {
                            previous.rise
                                + rise_across(previous.length(), length, height - previous.z, 1.0)
                        },
                    );
                    cuts.push(cut);
                }
                Err(reason) if cap_run == 0.0 => return Err(reason),
                Err(_) => {}
            }
        }
        if cuts.is_empty() {
            return Err("No cut across local Z gives outline wrap a side wall to follow".into());
        }
        let mean_length = cuts.iter().map(Cut::length).sum::<f64>() / cuts.len() as f64;
        if !mean_length.is_finite() || mean_length <= 0.0 {
            return Err("Outline wrap did not find a finite perimeter".into());
        }
        Ok(Self {
            center,
            mean_length,
            cuts,
        })
    }

    /// Perimeter share from the -Y seam, and the integral of dz / perimeter.
    pub(crate) fn place(&self, [x, y, z]: [f64; 3]) -> [f64; 2] {
        let [cx, cy] = self.center;
        let phi = turn((y - cy).atan2(x - cx) - SEAM);
        let next = self.cuts.partition_point(|cut| cut.z <= z);
        let a = &self.cuts[next.saturating_sub(1)];
        let u0 = a.along(phi, self.center);
        let l0 = a.length();
        if next == 0 || next == self.cuts.len() || z == a.z {
            return [u0 / l0, a.rise + (z - a.z) / l0];
        }
        let b = &self.cuts[next];
        let t = (z - a.z) / (b.z - a.z);
        let l1 = b.length();
        let u1 = b.along(phi, self.center);
        [
            (u0 + t * (u1 - u0)) / (l0 + t * (l1 - l0)),
            a.rise + rise_across(l0, l1, b.z - a.z, t),
        ]
    }

    pub(crate) fn repeats(&self, spacing: f64) -> f64 {
        // Same relative units and rounding as outlineWrapRepeats in mapping.js.
        (1.0 / (spacing / self.mean_length)).round().max(1.0)
    }
}

fn weld_coordinate(value: f64) -> u64 {
    let scaled = value * WELD_QUANT;
    let lower = scaled.floor();
    // JavaScript Math.round ties toward +infinity, and its map equates ±0.
    let rounded = if scaled - lower >= 0.5 {
        lower + 1.0
    } else {
        lower
    };
    (rounded + 0.0).to_bits()
}

pub(crate) fn cap_weight(nz: f64) -> f64 {
    let off = nz.abs().min(1.0).acos().to_degrees();
    let t = ((CAP_WRAP_DEG - off) / (CAP_WRAP_DEG - CAP_FLAT_DEG)).clamp(0.0, 1.0);
    t * t * (3.0 - 2.0 * t)
}

fn slice(
    vertices: &[[f64; 3]],
    triangles: &[[usize; 3]],
    heights: &[f64],
    step: f64,
) -> Result<Vec<Vec<Segment>>, String> {
    let mut segments: Vec<Vec<Segment>> = heights.iter().map(|_| Vec::new()).collect();
    let mut segment_count = 0;
    let cap_cos = CAP_FLAT_DEG.to_radians().cos();
    for &face in triangles {
        let [a, b, c] = face.map(|id| vertices[id]);
        let lo = a[2].min(b[2]).min(c[2]);
        let hi = a[2].max(b[2]).max(c[2]);
        if hi <= lo {
            continue;
        }
        let [nx, ny, nz] = normal(a, b, c);
        let area = nx.hypot(ny).hypot(nz);
        let cap = area > 0.0 && nz.abs() >= cap_cos * area;
        let first = ((lo - heights[0]) / step).floor() as usize;
        let last = (((hi - heights[0]) / step).ceil() as usize).min(heights.len() - 1);
        for k in first..=last {
            let height = heights[k];
            let mut ends = (0..3)
                .filter_map(|edge| cross_edge(face[edge], face[(edge + 1) % 3], vertices, height));
            let (Some(mut start), Some(mut end), None) = (ends.next(), ends.next(), ends.next())
            else {
                continue;
            };
            let [dx, dy] = subtract(end.point, start.point);
            // z × the outward normal runs counterclockwise around a side wall.
            if -dx * ny + dy * nx < 0.0 {
                std::mem::swap(&mut start, &mut end)
            }
            segment_count += 1;
            if segment_count > MAX_SEGMENTS {
                return Err(
                    "The outline crosses too many mesh edges for the prototype's table budget"
                        .into(),
                );
            }
            segments[k].push(Segment { start, end, cap });
        }
    }
    Ok(segments)
}

fn cross_edge(a: usize, b: usize, vertices: &[[f64; 3]], height: f64) -> Option<End> {
    let (a_point, b_point) = (vertices[a], vertices[b]);
    if (a_point[2] >= height) == (b_point[2] >= height) {
        return None;
    }
    let (below, above) = if a_point[2] < height {
        (a_point, b_point)
    } else {
        (b_point, a_point)
    };
    let f = (height - below[2]) / (above[2] - below[2]);
    Some(End {
        edge: [a.min(b), a.max(b)],
        point: std::array::from_fn(|i| below[i] + f * (above[i] - below[i])),
    })
}

fn largest_loop(segments: &[Segment]) -> Option<(Vec<Point>, f64)> {
    let mut by_start: BTreeMap<Edge, Vec<usize>> = BTreeMap::new();
    let mut by_end: BTreeMap<Edge, Vec<usize>> = BTreeMap::new();
    for (i, segment) in segments.iter().enumerate() {
        by_start.entry(segment.start.edge).or_default().push(i);
        by_end.entry(segment.end.edge).or_default().push(i);
    }
    let mut used = vec![false; segments.len()];
    let mut best = None;
    let mut best_area = 0.0_f64;
    for (i, initial) in segments.iter().enumerate() {
        if used[i] {
            continue;
        }
        let mut ring = Vec::new();
        let mut cap_run = 0.0;
        let mut at = i;
        let mut forward = true;
        let closed = loop {
            used[at] = true;
            let segment = &segments[at];
            let (start, end) = if forward {
                (segment.start, segment.end)
            } else {
                (segment.end, segment.start)
            };
            ring.push(start.point);
            if segment.cap {
                cap_run += distance(start.point, end.point)
            }
            if end.edge == initial.start.edge {
                break true;
            }
            let unused = |ids: &Vec<usize>| ids.iter().copied().find(|&j| !used[j]);
            let ahead = by_start.get(&end.edge).and_then(unused);
            let back = || by_end.get(&end.edge).and_then(unused);
            let Some(next) = ahead.or_else(back) else {
                break false;
            };
            forward = ahead.is_some();
            at = next;
        };
        if !closed {
            continue;
        }
        let area: f64 = ring
            .iter()
            .zip(ring.iter().cycle().skip(1))
            .map(|(&a, &b)| cross(a, b))
            .sum();
        if area.abs() > best_area {
            best_area = area.abs();
            if area < 0.0 {
                ring.reverse()
            }
            best = Some((ring, cap_run));
        }
    }
    best
}

fn fill_shallow_pockets(ring: &[Point]) -> Vec<Point> {
    let count = ring.len();
    if count < 4 {
        return ring.to_vec();
    }
    let orientation = |o: usize, a: usize, b: usize| {
        cross(subtract(ring[a], ring[o]), subtract(ring[b], ring[o]))
    };
    let mut order: Vec<_> = (0..count).collect();
    order.sort_by(|&a, &b| {
        ring[a][0]
            .total_cmp(&ring[b][0])
            .then(ring[a][1].total_cmp(&ring[b][1]))
    });
    let mut chain = Vec::new();
    for pass in [&order, &order.iter().rev().copied().collect()] {
        let start = chain.len();
        for &i in pass {
            while chain.len() >= start + 2
                && orientation(chain[chain.len() - 2], chain[chain.len() - 1], i) <= 0.0
            {
                chain.pop();
            }
            chain.push(i);
        }
        chain.pop();
    }
    chain.sort_unstable();
    chain.dedup();
    if chain.len() < 3 {
        return ring.to_vec();
    }
    let mut outline = Vec::new();
    for (&a, &b) in chain.iter().zip(chain.iter().cycle().skip(1)) {
        outline.push(ring[a]);
        let edge = distance(ring[a], ring[b]);
        let pocket = ((a + 1)..).map(|i| i % count).take_while(|&i| i != b);
        if edge > 0.0
            && pocket
                .clone()
                .any(|i| orientation(a, b, i).abs() / edge > POCKET_MM)
        {
            outline.extend(pocket.map(|i| ring[i]));
        }
    }
    outline
}

fn cut_table(z: f64, ring: &[Point], center: Point) -> Result<Cut, String> {
    let distinct: Vec<_> = ring
        .iter()
        .zip(ring.iter().cycle().skip(1))
        .filter_map(|(&a, &b)| (distance(a, b) > 1e-12).then_some(a))
        .collect();
    let outline = fill_shallow_pockets(&distinct);
    let n = outline.len();
    let angles: Vec<_> = outline
        .iter()
        .map(|&p| {
            let [x, y] = subtract(p, center);
            y.atan2(x)
        })
        .collect();
    let steps: Vec<_> = angles
        .iter()
        .zip(angles.iter().cycle().skip(1))
        .map(|(&a, &b)| half(b - a))
        .collect();
    if n < 3 || steps.iter().sum::<f64>() < PI {
        return Err(format!(
            "At z = {z:.2} mm, the body center lies outside its outline"
        ));
    }

    // The first lap establishes angular visibility. The other two contain the seam window.
    let mut pieces = Vec::new();
    let mut start = Sample {
        angle: angles[0],
        distance: 0.0,
        point: outline[0],
    };
    let mut most = start.angle;
    let mut seen_distance = 0.0;
    let mut hidden: f64 = 0.0;
    for i in 0..3 * n {
        let point = outline[(i + 1) % n];
        let end = Sample {
            angle: start.angle + steps[i % n],
            distance: start.distance + distance(start.point, point),
            point,
        };
        if end.angle > most {
            let visible = if start.angle >= most {
                start
            } else {
                start.at_angle(end, most, center)
            };
            if i >= n {
                hidden = hidden.max(visible.distance - seen_distance);
                pieces.push([visible, end]);
            }
            seen_distance = end.distance;
            most = end.angle;
        }
        start = end;
    }
    if hidden > FOLD_MM {
        return Err(format!(
            "At z = {z:.2} mm, a fold hides {hidden:.2} mm of the outline from the body center"
        ));
    }

    let angle = pieces.first().ok_or("The outline has no usable seam")?[0].angle;
    let from = angle + turn(SEAM - angle);
    let to = from + TAU;
    let mut table = Vec::new();
    for [a, b] in pieces {
        if b.angle <= from || a.angle >= to {
            continue;
        }
        table.push(if a.angle < from {
            a.at_angle(b, from, center)
        } else {
            a
        });
        table.push(if b.angle > to {
            a.at_angle(b, to, center)
        } else {
            b
        });
    }
    let Some(first) = table.first() else {
        return Err("The outline has no usable seam".into());
    };
    let origin = first.distance;
    for point in &mut table {
        point.distance -= origin
    }
    let cut = Cut {
        z,
        rise: 0.0,
        table,
    };
    if cut.length() > 0.0 {
        Ok(cut)
    } else {
        Err("The outline has no usable perimeter".into())
    }
}

impl Cut {
    fn length(&self) -> f64 {
        self.table[self.table.len() - 1].distance
    }

    fn along(&self, phi: f64, center: Point) -> f64 {
        let angle = self.table[0].angle + phi;
        let index = self.table[..self.table.len() - 1]
            .partition_point(|p| p.angle <= angle)
            .saturating_sub(1);
        self.table[index]
            .at_angle(self.table[index + 1], angle, center)
            .distance
    }
}

impl Sample {
    fn at_angle(self, end: Self, angle: f64, center: Point) -> Self {
        let ray = [angle.cos(), angle.sin()];
        let edge = subtract(end.point, self.point);
        let across = cross(edge, ray);
        let f = if across.abs() < 1e-15 {
            0.0
        } else {
            (-cross(subtract(self.point, center), ray) / across).clamp(0.0, 1.0)
        };
        Self {
            angle,
            distance: self.distance + f * (end.distance - self.distance),
            point: std::array::from_fn(|i| self.point[i] + f * edge[i]),
        }
    }
}

fn rise_across(from: f64, to: f64, span: f64, t: f64) -> f64 {
    let x = (to - from) * t / from;
    span * t * (if x == 0.0 { 1.0 } else { x.ln_1p() / x }) / from
}

fn turn(angle: f64) -> f64 {
    angle.rem_euclid(TAU)
}

fn half(angle: f64) -> f64 {
    let turn = turn(angle);
    if turn > PI { turn - TAU } else { turn }
}

fn subtract([a, b]: Point, [c, d]: Point) -> Point {
    [a - c, b - d]
}

fn cross([a, b]: Point, [c, d]: Point) -> f64 {
    a * d - b * c
}

fn distance(a: Point, b: Point) -> f64 {
    let [x, y] = subtract(a, b);
    x.hypot(y)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        displacement::{Options, Projection, displace},
        pattern::Pattern,
    };

    #[test]
    fn matches_pinned_bumpmesh_uv_and_bakes_a_rounded_box() {
        let reference = include_str!("../tests/fixtures/outline-reference.txt");
        let mut mesh = IndexedMesh {
            positions: Vec::new(),
            triangles: Vec::new(),
        };
        let mut probes: Vec<[f64; 5]> = Vec::new();
        let mut metadata: Option<[f64; 2]> = None;
        for line in reference.lines().filter(|line| !line.starts_with('#')) {
            let (kind, values) = line.split_once(' ').unwrap();
            let numbers = || {
                values
                    .split_whitespace()
                    .map(|value| value.parse::<f64>().unwrap())
            };
            match kind {
                "meta" => metadata = Some(numbers().collect::<Vec<_>>().try_into().unwrap()),
                "v" => mesh
                    .positions
                    .push(numbers().collect::<Vec<_>>().try_into().unwrap()),
                "f" => mesh.triangles.push(
                    values
                        .split_whitespace()
                        .map(|i| i.parse::<u32>().unwrap())
                        .collect::<Vec<_>>()
                        .try_into()
                        .unwrap(),
                ),
                "uv" => probes.push(numbers().collect::<Vec<_>>().try_into().unwrap()),
                _ => panic!("Unknown fixture row {kind}"),
            }
        }
        let [perimeter, scale_mm] = metadata.unwrap();
        let outline = OutlineWrap::build(&mesh).unwrap();
        assert!((outline.mean_length - perimeter).abs() < 1e-8);
        assert_eq!(probes.len(), 66);
        for [x, y, z, u, v] in probes {
            let point = [x, y, z];
            let [share, rise] = outline.place(point);
            let repeats = outline.repeats(scale_mm);
            for (observed, expected) in [(share * repeats, u), (rise * repeats, v)] {
                let delta = observed - expected;
                assert!(
                    (delta - delta.round()).abs() < 1e-8,
                    "{point:?}: {observed} vs {expected}"
                );
            }
        }

        let original = mesh.positions.clone();
        let baked = displace(
            mesh,
            Options {
                projection: Projection::OutlineWrap,
                pattern: Pattern::RoundedBumps,
                scale_mm,
                depth_mm: 0.2,
                resolution_mm: 1.1,
            },
        )
        .unwrap();
        assert_eq!(&baked.positions[..original.len()], &original);
        assert!(baked.triangles.len() > 80);
    }
}
