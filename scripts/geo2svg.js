// Convert SF supervisor district GeoJSON into compact SVG path data for mockups.
// Usage: node geo2svg.js <in.geojson> <out.json>
const fs = require('fs');
const [, , inPath, outPath] = process.argv;
const gj = JSON.parse(fs.readFileSync(inPath, 'utf8'));

const W = 600, H = 560, PAD = 12;
const LON_MIN_KEEP = -122.53; // drop far-offshore islands (Farallones) so the city fills the frame

const polys = []; // {dist, rings:[[ [lon,lat],... ]]}
for (const f of gj.features) {
  const dist = Number(f.properties.sup_dist);
  const g = f.geometry;
  const list = g.type === 'Polygon' ? [g.coordinates] : g.coordinates;
  for (const poly of list) {
    const outer = poly[0];
    if (outer.every(([lon]) => lon < LON_MIN_KEEP)) continue;
    // drop bay islands (Treasure Island, Yerba Buena, Alcatraz) so the mainland fills the frame
    if (outer.every(([lon, lat]) => lon > -122.383 && lat > 37.805)) continue;
    if (outer.every(([, lat]) => lat > 37.815)) continue;
    polys.push({ dist, sup: f.properties.sup_name, rings: poly });
  }
}

let minLon = Infinity, maxLon = -Infinity, minLat = Infinity, maxLat = -Infinity;
for (const p of polys) for (const r of p.rings) for (const [lon, lat] of r) {
  minLon = Math.min(minLon, lon); maxLon = Math.max(maxLon, lon);
  minLat = Math.min(minLat, lat); maxLat = Math.max(maxLat, lat);
}
const k = Math.cos(((minLat + maxLat) / 2) * Math.PI / 180);
const spanX = (maxLon - minLon) * k, spanY = maxLat - minLat;
const s = Math.min((W - 2 * PAD) / spanX, (H - 2 * PAD) / spanY);
const offX = (W - spanX * s) / 2, offY = (H - spanY * s) / 2;
const proj = ([lon, lat]) => [offX + (lon - minLon) * k * s, offY + (maxLat - lat) * s];

// Drop points closer than tol px to the previously kept point.
function simplify(pts, tol) {
  const out = [pts[0]];
  for (let i = 1; i < pts.length; i++) {
    const [x, y] = pts[i], [px, py] = out[out.length - 1];
    if (Math.hypot(x - px, y - py) >= tol || i === pts.length - 1) out.push(pts[i]);
  }
  return out;
}

const byDist = {};
for (const p of polys) {
  const d = byDist[p.dist] || (byDist[p.dist] = { id: p.dist, sup: p.sup, d: '', area: 0, cx: 0, cy: 0 });
  for (const ring of p.rings) {
    const pts = simplify(ring.map(proj), 1.6);
    if (pts.length < 4) continue;
    d.d += 'M' + pts.map(([x, y]) => x.toFixed(1) + ' ' + y.toFixed(1)).join('L') + 'Z';
    // area-weighted centroid of the outer ring for label placement
    let a = 0, cx = 0, cy = 0;
    for (let i = 0; i < pts.length - 1; i++) {
      const [x0, y0] = pts[i], [x1, y1] = pts[i + 1];
      const c = x0 * y1 - x1 * y0; a += c; cx += (x0 + x1) * c; cy += (y0 + y1) * c;
    }
    a /= 2;
    if (Math.abs(a) > Math.abs(d.area)) { d.area = a; d.cx = cx / (6 * a); d.cy = cy / (6 * a); }
  }
}
const out = Object.values(byDist).sort((a, b) => a.id - b.id)
  .map(({ id, sup, d, cx, cy }) => ({ id, sup, d, cx: +cx.toFixed(1), cy: +cy.toFixed(1) }));
fs.writeFileSync(outPath, JSON.stringify({ w: W, h: H, districts: out }));
console.log('districts', out.length, 'bytes', fs.statSync(outPath).size);
out.forEach(o => console.log(o.id, o.sup, o.cx, o.cy, o.d.length));
