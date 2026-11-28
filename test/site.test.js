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
});
