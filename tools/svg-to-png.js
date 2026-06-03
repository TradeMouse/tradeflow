import fs from 'fs';
import path from 'path';
import sharp from 'sharp';

const files = [
  'tradeflow-logo.svg',
  'tradeflow-logo-tf-front.svg'
];

async function convert() {
  for (const file of files) {
    const inPath = path.resolve(file);
    if (!fs.existsSync(inPath)) {
      console.error(`Input not found: ${inPath}`);
      continue;
    }
    const outName = file.replace(/\.svg$/i, '.png');
    const outPath = path.resolve(outName);
    try {
      const svg = fs.readFileSync(inPath);
      // Render at 1024x1024 while preserving aspect ratio
      await sharp(svg)
        .resize({ width: 1024, height: 1024, fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } })
        .png({ quality: 90 })
        .toFile(outPath);
      console.log(`Wrote ${outPath}`);
    } catch (err) {
      console.error(`Failed to convert ${file}:`, err);
    }
  }
}

convert().catch(err => {
  console.error(err);
  process.exit(1);
});
