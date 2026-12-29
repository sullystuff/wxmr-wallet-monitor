// A small pixel landscape drawn at native pixel resolution.
const canvas = document.querySelector('canvas'),
  c = canvas.getContext('2d')
const w = canvas.width,
  h = canvas.height,
  sun = 361,
  shore = 106
let seed = 37
const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647
function rect(x, y, width, height, color) {
  c.fillStyle = color
  c.fillRect(Math.round(x), Math.round(y), Math.round(width), Math.round(height))
}
const sky = c.createRadialGradient(sun, 84, 5, sun, 84, 204)
;['#ffa049', '#d76432', '#793828', '#412630', '#24202a', '#191b21'].forEach((color, i) =>
  sky.addColorStop([0, 0.17, 0.32, 0.5, 0.72, 1][i], color),
)
rect(0, 0, w, h, sky)
for (let i = 0; i < 190; i++) {
  let x = rand() * w,
    y = rand() * 80
  rect(x, y, 1, 1, 'rgba(255,223,184,' + (rand() * 0.75 + 0.18) + ')')
  if (i % 22 === 0) {
    rect(x - 1, y, 3, 1, '#ffd89988')
    rect(x, y - 1, 1, 3, '#ffd89988')
  }
}
for (const [x, y, n] of [
  [254, 26, 26],
  [463, 17, 14],
  [313, 40, 9],
]) {
  for (let i = 0; i < n; i++) rect(x + i, y - i * 0.48, 1, 1, 'rgba(255,212,160,' + (1 - i / n) * 0.85 + ')')
}
for (let i = 0; i < 75; i++) {
  let x = rand() * w,
    y = 39 + rand() * 47
  rect(x, y, 5 + rand() * 40, 1, rand() > 0.5 ? '#ffa26524' : '#2a1b311f')
}
for (let y = -31; y <= 31; y++) {
  const r = Math.round(Math.sqrt(31 ** 2 - y * y))
  if (y > 4 && y % 5 === 0) continue
  rect(sun - r, 61 + y, 2 * r + 1, 1, y < -12 ? '#ffdb89' : y < 5 ? '#ffc168' : '#ff9c47')
}
function ridge(points, rough) {
  const out = []
  for (let i = 1; i < points.length; i++) {
    let [x, y] = points[i - 1],
      [end, z] = points[i],
      drift = 0
    for (; x < end; x++) {
      drift = drift * 0.75 + (rand() - 0.5) * rough
      out[x] = Math.round(y + ((z - y) * (x - points[i - 1][0])) / (end - points[i - 1][0]) + drift)
    }
  }
  return out
}
function mountains(points, color, light, rough, depth) {
  const line = ridge(points, rough)
  line.forEach((y, x) => rect(x, y, 1, h - y, color))
  line.forEach((y, x) => {
    const dir = x < sun ? 1 : -1
    if (line[x + dir * 3] < y || rand() < 0.17) return
    const length = rand() * depth
    for (let i = 0; i < length; i++) {
      const j = x + Math.round(i * dir * 0.63)
      if (line[j] <= y + i && rand() > 0.16 + (i / length) * 0.6) rect(j, y + i, 1, 1, light)
    }
  })
}
mountains(
  [
    [0, 72],
    [190, 50],
    [254, 69],
    [292, 43],
    [308, 57],
    [323, 49],
    [355, 75],
    [367, 67],
    [378, 72],
    [406, 53],
    [443, 70],
    [540, 25],
  ],
  '#ae5238',
  '#f58a44',
  3,
  13,
)
mountains(
  [
    [0, 56],
    [113, 55],
    [165, 71],
    [227, 38],
    [239, 46],
    [246, 44],
    [284, 72],
    [300, 65],
    [327, 83],
    [353, 77],
    [376, 88],
    [424, 47],
    [439, 55],
    [485, 29],
    [540, 66],
  ],
  '#713737',
  '#d06338',
  3,
  21,
)
mountains(
  [
    [0, 71],
    [113, 43],
    [167, 58],
    [203, 47],
    [237, 68],
    [253, 62],
    [294, 83],
    [313, 79],
    [350, 95],
    [382, 90],
    [401, 81],
    [417, 78],
    [464, 47],
    [482, 58],
    [524, 32],
    [540, 40],
  ],
  '#422634',
  '#934436',
  2.5,
  12,
)
mountains(
  [
    [0, 68],
    [148, 75],
    [196, 64],
    [231, 80],
    [248, 77],
    [315, 98],
    [355, 102],
    [410, 90],
    [449, 69],
    [463, 73],
    [540, 49],
  ],
  '#29202b',
  '#552c33',
  2,
  9,
)
const water = c.createLinearGradient(0, shore, 0, h)
water.addColorStop(0, '#b7593a')
water.addColorStop(1, '#30202d')
rect(0, shore, w, h, water)
for (let i = 0; i < 500; i++) {
  const x = rand() * w,
    y = shore + rand() * (h - shore)
  rect(x, y, rand() * 24, 1, rand() < 0.5 ? '#241c2855' : '#ff84411f')
}
for (let i = 0; i < 135; i++) {
  const y = shore + rand() * (h - shore)
  rect(
    sun + (rand() - 0.5) * (30 + y - shore) - 5,
    y,
    rand() * 14,
    1,
    rand() < 0.6 ? '#ff963fad' : '#ffcc69b0',
  )
}
function tree(x, y, size, color) {
  rect(x, y - size, 1, size, color)
  for (let i = 2; i < size * 0.91; i++) {
    let r = i * (0.07 + rand() * 0.13)
    rect(x - r, y - size + i, r * 2 + 1, 1, color)
    if (rand() > 0.65) rect(x - r - 1, y - size + i + 1, 2 * r + 3, 1, color)
  }
}
function bank(points, color, scale) {
  ridge(points, 1.5).forEach((y, x) => {
    if (y >= h) return
    rect(x, y, 1, h - y, color)
    if (rand() < 0.46) tree(x, y, (0.2 + rand() ** 3) * scale * Math.min(1, Math.abs(x - sun) / 140), color)
  })
}
bank(
  [
    [0, 86],
    [184, 85],
    [260, 100],
    [320, 110],
    [340, 153],
    [382, 153],
    [402, 109],
    [441, 101],
    [540, 78],
  ],
  '#201b25',
  18,
)
bank(
  [
    [0, 67],
    [132, 71],
    [189, 89],
    [238, 104],
    [295, 121],
    [327, 155],
    [396, 155],
    [434, 120],
    [480, 103],
    [540, 86],
  ],
  '#171720',
  32,
)
bank(
  [
    [0, 94],
    [162, 103],
    [215, 117],
    [279, 135],
    [325, 151],
    [412, 152],
    [487, 122],
    [540, 107],
  ],
  '#101218',
  52,
)
for (const [x, y, n] of [
  [172, 115, 67],
  [205, 122, 56],
  [240, 131, 47],
  [501, 130, 79],
  [516, 127, 64],
  [467, 138, 51],
  [534, 124, 91],
])
  tree(x, y, n, '#101218')
