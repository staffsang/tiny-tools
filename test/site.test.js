import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
    generateLlmsTxt,
    generateRobotsTxt,
    jsonToCsv,
    csvToJson,
    jsonToYaml,
} from '../assets/converters.js';
import {
    detectImageFormat,
    inspectImageMetadata,
    stripJpegMetadata,
    stripPngMetadata,
    computeResizeDimensions,
    formatBytes,
    calcSavingsPercent,
    buildOutputFilename,
} from '../assets/image-utils.js';

const ROOT = path.resolve(import.meta.dirname, '..');

test('generateLlmsTxt and generateRobotsTxt produce valid output', () => {
    const llms = generateLlmsTxt({
        siteName: 'Demo',
        summary: 'Summary line',
        sections: [{ title: 'Docs', links: [{ label: 'Home', url: 'https://example.com', desc: 'Main' }] }],
    });
    assert.match(llms, /^# Demo/m);
    assert.match(llms, /^> Summary line/m);
    assert.match(llms, /- \[Home\]\(https:\/\/example\.com\): Main/);

    const robots = generateRobotsTxt({
        sitemapUrl: 'https://example.com/sitemap.xml',
        policies: { GPTBot: 'disallow', ClaudeBot: 'allow' },
    });
    assert.match(robots, /User-agent: GPTBot\nDisallow: \//);
    assert.match(robots, /User-agent: ClaudeBot\nAllow: \//);
    assert.match(robots, /Sitemap: https:\/\/example\.com\/sitemap\.xml/);
});

test('jsonToCsv <-> csvToJson round-trip preserves commas and quotes', () => {
    const src = JSON.stringify([
        { name: 'Alice, "Bob"', role: 'Dev' },
        { name: 'Charlie', role: 'PM' },
    ]);
    const csv = jsonToCsv(src);
    const back = JSON.parse(csvToJson(csv));
    assert.equal(back.length, 2);
    assert.equal(back[0].name, 'Alice, "Bob"');
    assert.equal(back[1].role, 'PM');

    const yaml = jsonToYaml(src);
    assert.match(yaml, /role: Dev/);
});

test('static pages and SEO files exist with required metadata and no local paths', () => {
    const htmlFiles = [
        'index.html',
        'tools/llms-txt-generator/index.html',
        'tools/json-csv-converter/index.html',
        'tools/image-compressor/index.html',
    ];
    for (const rel of htmlFiles) {
        const content = fs.readFileSync(path.join(ROOT, rel), 'utf8');
        assert.match(content, /<title>.*<\/title>/i, `${rel} missing <title>`);
        assert.match(content, /<meta\s+name="description"/i, `${rel} missing meta description`);
        assert.match(content, /application\/ld\+json/i, `${rel} missing JSON-LD`);
        assert.doesNotMatch(content, /[A-Za-z]:\\Users\\|f:\\Gmini/i, `${rel} leaks local path`);
    }
    for (const rel of ['robots.txt', 'sitemap.xml', 'llms.txt']) {
        assert.ok(fs.existsSync(path.join(ROOT, rel)), `Missing ${rel}`);
    }
    assert.match(fs.readFileSync(path.join(ROOT, 'sitemap.xml'), 'utf8'), /tools\/image-compressor\//);
    assert.match(fs.readFileSync(path.join(ROOT, 'llms.txt'), 'utf8'), /tools\/image-compressor\//);
    assert.match(fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8'), /https:\/\/afdian\.com\/a\/jiqijiqimao/);
    assert.match(fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8'), /https:\/\/afdian\.com\/a\/jiqijiqimao/);
});

test('image-utils strips JPEG EXIF/COM and PNG eXIf/tEXt losslessly', () => {
    const exifPayload = Buffer.from('Exif\0\0MM\0*', 'ascii');
    const app1Len = 2 + exifPayload.length;
    const comPayload = Buffer.from('secret', 'ascii');
    const comLen = 2 + comPayload.length;
    const jpeg = Buffer.concat([
        Buffer.from([0xff, 0xd8]),
        Buffer.from([0xff, 0xe1, (app1Len >> 8) & 0xff, app1Len & 0xff]),
        exifPayload,
        Buffer.from([0xff, 0xfe, (comLen >> 8) & 0xff, comLen & 0xff]),
        comPayload,
        Buffer.from([0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00, 0xaa, 0xff, 0xd9]),
    ]);
    assert.equal(detectImageFormat(jpeg), 'jpeg');
    const jpegMeta = inspectImageMetadata(jpeg);
    assert.equal(jpegMeta.hasExif, true);
    assert.equal(jpegMeta.hasComment, true);

    const cleanJpeg = stripJpegMetadata(jpeg);
    const cleanJpegMeta = inspectImageMetadata(cleanJpeg);
    assert.equal(cleanJpegMeta.hasExif, false);
    assert.equal(cleanJpegMeta.hasComment, false);
    assert.ok(cleanJpeg.length < jpeg.length);

    const makePngChunk = (type, data) => {
        const len = Buffer.alloc(4);
        len.writeUInt32BE(data.length, 0);
        return Buffer.concat([len, Buffer.from(type, 'ascii'), data, Buffer.alloc(4)]);
    };
    const png = Buffer.concat([
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
        makePngChunk('IHDR', Buffer.alloc(13)),
        makePngChunk('eXIf', Buffer.from('MM\0*', 'ascii')),
        makePngChunk('tEXt', Buffer.from('Software\0Camera', 'ascii')),
        makePngChunk('IDAT', Buffer.from([1, 2, 3])),
        makePngChunk('IEND', Buffer.alloc(0)),
    ]);
    assert.equal(detectImageFormat(png), 'png');
    const pngMeta = inspectImageMetadata(png);
    assert.equal(pngMeta.hasExif, true);
    assert.equal(pngMeta.hasPngText, true);

    const cleanPng = stripPngMetadata(png);
    const cleanPngMeta = inspectImageMetadata(cleanPng);
    assert.equal(cleanPngMeta.hasExif, false);
    assert.equal(cleanPngMeta.hasPngText, false);
    assert.ok(cleanPng.length < png.length);
});

test('image-utils resize, formatBytes, calcSavingsPercent, buildOutputFilename', () => {
    assert.deepEqual(computeResizeDimensions(2000, 1000, 1000, null), { width: 1000, height: 500 });
    assert.deepEqual(computeResizeDimensions(800, 600, 1920, 1080), { width: 800, height: 600 });
    assert.equal(formatBytes(512), '512 B');
    assert.equal(formatBytes(2048), '2.0 KB');
    assert.equal(calcSavingsPercent(1000, 250), 75);
    assert.equal(buildOutputFilename('photo.jpg', 'image/webp', false), 'photo.min.webp');
    assert.equal(buildOutputFilename('photo.jpg', 'image/jpeg', true), 'photo.clean.jpg');
});
