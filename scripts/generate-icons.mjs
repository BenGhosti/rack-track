import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';

const iconsDir = path.resolve('static/icons');
const targets = [
	{ src: 'icon.svg', out: 'icon-192.png', size: 192 },
	{ src: 'icon.svg', out: 'icon-512.png', size: 512 },
	{ src: 'icon-maskable.svg', out: 'icon-maskable-512.png', size: 512 },
	{ src: 'icon.svg', out: 'apple-touch-icon.png', size: 180 }
];

for (const target of targets) {
	const svg = fs.readFileSync(path.join(iconsDir, target.src));
	await sharp(svg, { density: 384 })
		.resize(target.size, target.size)
		.png()
		.toFile(path.join(iconsDir, target.out));
	console.log(`generated ${target.out}`);
}
