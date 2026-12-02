#[derive(Clone, Copy, Default)]
#[cfg_attr(target_arch = "wasm32", derive(serde::Deserialize))]
#[cfg_attr(target_arch = "wasm32", serde(rename_all = "kebab-case"))]
pub(crate) enum Pattern {
    #[default]
    Ribs,
    CarbonTwill,
    Bricks,
    RoundedBumps,
    DiamondKnurl,
}

impl Pattern {
    pub(crate) fn samples_per_repeat(self) -> f64 {
        match self {
            Self::Ribs => 4.0,
            Self::Bricks | Self::RoundedBumps => 6.0,
            Self::CarbonTwill | Self::DiamondKnurl => 8.0,
        }
    }

    /// Sample a periodic height field in tile coordinates, with 1.0 at full relief.
    pub(crate) fn height(self, u: f64, v: f64) -> f64 {
        let u = u.rem_euclid(1.0);
        let v = v.rem_euclid(1.0);
        match self {
            Self::Ribs => raised_wave(u),
            Self::CarbonTwill => {
                // A 2-over, 2-under diagonal twill. Shape the raised bundle along
                // its long axis and tuck its ends into the neighbouring bundles.
                let column = u * 4.0;
                let row = v * 4.0;
                let x = column.fract();
                let y = row.fract();
                let crossing = ((column.floor() - row.floor()) as i32).rem_euclid(4);
                let (across, along) = match crossing {
                    0 => (x, (1.0 + y) * 0.5),
                    1 => (x, y * 0.5),
                    2 => (y, x * 0.5),
                    _ => (y, (1.0 + x) * 0.5),
                };
                raised_wave(across) * rounded_edge(along, 0.0, 0.22)
            }
            Self::Bricks => {
                let row = v * 2.0;
                let across = (u + row.floor() * 0.5).rem_euclid(1.0);
                rounded_edge(across, 0.035, 0.13) * rounded_edge(row.fract(), 0.065, 0.22)
            }
            Self::RoundedBumps => {
                let distance = (u - 0.5).hypot(v - 0.5);
                smoothstep(1.0 - distance / 0.46)
            }
            Self::DiamondKnurl => {
                let teeth = raised_wave(u + v) * raised_wave(u - v);
                teeth * teeth.sqrt()
            }
        }
    }
}

fn raised_wave(phase: f64) -> f64 {
    (1.0 - (phase * std::f64::consts::TAU).cos()) / 2.0
}

fn rounded_edge(coordinate: f64, gap: f64, shoulder: f64) -> f64 {
    smoothstep((coordinate.min(1.0 - coordinate) - gap) / (shoulder - gap))
}

fn smoothstep(value: f64) -> f64 {
    let value = value.clamp(0.0, 1.0);
    value * value * (3.0 - 2.0 * value)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn new_patterns_tile_in_both_directions_and_are_distinct() {
        let points = [(0.188, 0.224), (0.534, 0.497), (0.321, 0.373), (0.73, 0.16)];
        let patterns = [
            Pattern::CarbonTwill,
            Pattern::Bricks,
            Pattern::RoundedBumps,
            Pattern::DiamondKnurl,
        ];
        let samples = patterns.map(|pattern| {
            points.map(|(u, v)| {
                let height = pattern.height(u, v);
                assert!((0.0..=1.0).contains(&height));
                assert!((height - pattern.height(u + 1.0, v)).abs() < 1e-12);
                assert!((height - pattern.height(u, v + 1.0)).abs() < 1e-12);
                height
            })
        });
        for (index, sample) in samples.iter().enumerate() {
            assert!(sample.iter().any(|&height| height > 0.0));
            assert!(!samples[..index].contains(sample));
        }
    }
}
