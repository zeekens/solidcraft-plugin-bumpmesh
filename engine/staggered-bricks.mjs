// SPDX-License-Identifier: AGPL-3.0-only

const width = 64;
const height = 64;
const data = new Uint8ClampedArray(width * height * 4);

function roundedEdge(coordinate, gap, shoulder) {
  const distance = Math.min(coordinate, 1 - coordinate);
  const t = Math.max(0, Math.min(1, (distance - gap) / (shoulder - gap)));
  return t * t * (3 - 2 * t);
}

// Match the earlier Rust brick profile. A full tile has two courses so the
// alternating half-brick joint repeats cleanly in both directions.
const brickProfile = Array.from({ length: width }, (_, x) => roundedEdge((x + 0.5) / width, 0.035, 0.13));
for (let y = 0; y < height; y++) {
  // Image rows run from the top. BumpMesh samples V from the bottom.
  const course = 2 * (1 - (y + 0.5) / height);
  const shift = Math.floor(course) * (width / 2);
  const courseHeight = roundedEdge(course % 1, 0.065, 0.22);
  for (let x = 0; x < width; x++) {
    const level = Math.round(255 * brickProfile[(x + shift) % width] * courseHeight);
    const index = 4 * (y * width + x);
    data[index] = data[index + 1] = data[index + 2] = level;
    data[index + 3] = 255;
  }
}

export default { width, height, data };
