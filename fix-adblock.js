import fs from 'fs';

let content = fs.readFileSync('index.html', 'utf-8');

// Replace standard 'ad-' class prefixes in HTML
const replacements = [
  { from: /ad-grid/g, to: 'item-grid' },
  { from: /ad-card/g, to: 'item-card' },
  { from: /ad-img-placeholder/g, to: 'item-img-placeholder' },
  { from: /ad-img/g, to: 'item-img' },
  { from: /ad-body/g, to: 'item-body' },
  { from: /ad-titel/g, to: 'item-titel' },
  { from: /ad-meta/g, to: 'item-meta' },
  { from: /ad-actions/g, to: 'item-actions' },
  { from: /ad-btn/g, to: 'item-btn' },
  { from: /ad-link/g, to: 'item-link' },
  { from: /ad-container/g, to: 'item-container' },
  { from: /id="card-\$\{ad\.id\}"/g, to: 'id="item-${ad.id}"' }, // for JS template literal
  { from: /verwijderAd/g, to: 'verwijderItem' },
  { from: /\/api\/advertenties/g, to: '/api/aanbod' }, // also fix API endpoints!
];

for (const { from, to } of replacements) {
  content = content.replace(from, to);
}

fs.writeFileSync('index.html', content, 'utf-8');

// Also update backend API
let serverContent = fs.readFileSync('dashboard-server.js', 'utf-8');
const serverReplacements = [
  { from: /\/api\/advertenties/g, to: '/api/aanbod' }
];

for (const { from, to } of serverReplacements) {
  serverContent = serverContent.replace(from, to);
}
fs.writeFileSync('dashboard-server.js', serverContent, 'utf-8');

console.log('Successfully fixed adblocker triggers in index.html and dashboard-server.js');
