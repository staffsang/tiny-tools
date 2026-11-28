export const AI_BOTS = [
    'GPTBot',
    'OAI-SearchBot',
    'ChatGPT-User',
    'ClaudeBot',
    'Claude-Web',
    'anthropic-ai',
    'PerplexityBot',
    'Google-Extended',
    'Googlebot',
    'Bytespider',
    'CCBot',
    'Meta-ExternalAgent',
];

/**
 * Generate a spec-compliant /llms.txt Markdown document.
 */
export function generateLlmsTxt({ siteName, summary, sections = [] }) {
    const name = String(siteName || 'My Website').trim();
    const lines = [`# ${name}`, ''];
    if (summary && String(summary).trim()) {
        lines.push(`> ${String(summary).trim()}`, '');
    }
    for (const sec of sections) {
        const title = String(sec.title || '').trim();
        const links = Array.isArray(sec.links) ? sec.links : [];
        if (!title && links.length === 0) continue;
        if (title) lines.push(`## ${title}`);
        for (const item of links) {
            const label = String(item.label || item.url || '').trim();
            const url = String(item.url || '').trim();
            const desc = String(item.desc || '').trim();
            if (!url) continue;
            lines.push(desc ? `- [${label}](${url}): ${desc}` : `- [${label}](${url})`);
        }
        lines.push('');
    }
    return lines.join('\n').trim() + '\n';
}

/**
 * Generate robots.txt with per-bot allow/disallow rules and optional Sitemap.
 */
export function generateRobotsTxt({ sitemapUrl = '', policies = {} }) {
    const lines = ['User-agent: *', 'Allow: /', ''];
    for (const bot of AI_BOTS) {
        const mode = policies[bot];
        if (mode === 'disallow') {
            lines.push(`User-agent: ${bot}`, 'Disallow: /', '');
        } else if (mode === 'allow') {
            lines.push(`User-agent: ${bot}`, 'Allow: /', '');
        }
    }
    if (sitemapUrl && String(sitemapUrl).trim()) {
        lines.push(`Sitemap: ${String(sitemapUrl).trim()}`);
    }
    return lines.join('\n').trim() + '\n';
}

function escapeCsvCell(value) {
    const str = value === null || value === undefined ? '' : typeof value === 'object' ? JSON.stringify(value) : String(value);
    if (/[",\r\n]/.test(str)) {
        return `"${str.replace(/"/g, '""')}"`;
    }
    return str;
}

/**
 * Convert a JSON array of objects into RFC-4180 CSV.
 */
export function jsonToCsv(jsonStr) {
    const parsed = JSON.parse(jsonStr);
    const rows = Array.isArray(parsed) ? parsed : [parsed];
    if (rows.length === 0) return '';
    const headers = [];
    const seen = new Set();
    for (const row of rows) {
        if (row && typeof row === 'object' && !Array.isArray(row)) {
            for (const key of Object.keys(row)) {
                if (!seen.has(key)) {
                    seen.add(key);
                    headers.push(key);
                }
            }
        }
    }
    if (headers.length === 0) {
        throw new Error('JSON must be an object or array of objects.');
    }
    const out = [headers.map(escapeCsvCell).join(',')];
    for (const row of rows) {
        out.push(headers.map((h) => escapeCsvCell(row?.[h])).join(','));
    }
    return out.join('\n');
}

/**
 * Parse RFC-4180 CSV into a formatted JSON string.
 */
export function csvToJson(csvStr) {
    const text = String(csvStr || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
    if (!text.trim()) return '[]';

    const rows = [];
    let currentRow = [];
    let currentCell = '';
    let inQuotes = false;

    for (let i = 0; i < text.length; i += 1) {
        const ch = text[i];
        const next = text[i + 1];
        if (inQuotes) {
            if (ch === '"' && next === '"') {
                currentCell += '"';
                i += 1;
            } else if (ch === '"') {
                inQuotes = false;
            } else {
                currentCell += ch;
            }
        } else if (ch === '"') {
            inQuotes = true;
        } else if (ch === ',') {
            currentRow.push(currentCell);
            currentCell = '';
        } else if (ch === '\n') {
            currentRow.push(currentCell);
            rows.push(currentRow);
            currentRow = [];
            currentCell = '';
        } else {
            currentCell += ch;
        }
    }
    if (currentCell.length > 0 || currentRow.length > 0) {
        currentRow.push(currentCell);
        rows.push(currentRow);
    }

    const nonEmpty = rows.filter((r) => r.some((c) => c !== ''));
    if (nonEmpty.length < 2) return '[]';

    const headers = nonEmpty[0];
    const objects = nonEmpty.slice(1).map((row) => {
        const obj = {};
        headers.forEach((h, idx) => {
            obj[h] = row[idx] ?? '';
        });
        return obj;
    });
    return JSON.stringify(objects, null, 2);
}

function toYamlValue(val, indent = 0) {
    const pad = '  '.repeat(indent);
    if (val === null) return 'null';
    if (typeof val === 'boolean' || typeof val === 'number') return String(val);
    if (typeof val === 'string') {
        if (val.includes('\n')) {
            const block = val
                .split('\n')
                .map((l) => `${pad}  ${l}`)
                .join('\n');
            return `|\n${block}`;
        }
        if (val === '' || /[:#\[\]{}&*!|>'"%@`]/.test(val) || /^\s|\s$/.test(val)) {
            return JSON.stringify(val);
        }
        return val;
    }
    if (Array.isArray(val)) {
        if (val.length === 0) return '[]';
        return val
            .map((item) => {
                if (item && typeof item === 'object') {
                    const nested = toYamlValue(item, indent + 1).replace(/^\s+/, '');
                    return `${pad}- ${nested}`;
                }
                return `${pad}- ${toYamlValue(item, indent + 1)}`;
            })
            .join('\n');
    }
    if (typeof val === 'object') {
        const keys = Object.keys(val);
        if (keys.length === 0) return '{}';
        return keys
            .map((k) => {
                const v = val[k];
                if (v && typeof v === 'object' && (!Array.isArray(v) || v.length > 0) && Object.keys(v).length > 0) {
                    return `${pad}${k}:\n${toYamlValue(v, indent + 1)}`;
                }
                return `${pad}${k}: ${toYamlValue(v, indent + 1)}`;
            })
            .join('\n');
    }
    return String(val);
}

/**
 * Convert JSON string to YAML.
 */
export function jsonToYaml(jsonStr) {
    const parsed = JSON.parse(jsonStr);
    return toYamlValue(parsed, 0) + '\n';
}

export function formatJson(jsonStr, indent = 2) {
    return JSON.stringify(JSON.parse(jsonStr), null, indent);
}

export function minifyJson(jsonStr) {
    return JSON.stringify(JSON.parse(jsonStr));
}
