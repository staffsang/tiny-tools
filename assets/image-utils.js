/**
 * Pure browser/Node ES module for offline image metadata inspection,
 * lossless EXIF/metadata stripping (JPEG/PNG), and resize/format helpers.
 */

const PNG_SIGNATURE = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const PNG_STRIP_CHUNKS = new Set(['eXIf', 'tEXt', 'zTXt', 'iTXt', 'tIME']);

function readUint16BE(bytes, offset) {
    return (bytes[offset] << 8) | bytes[offset + 1];
}

function readUint32BE(bytes, offset) {
    return (
        ((bytes[offset] << 24) >>> 0) +
        (bytes[offset + 1] << 16) +
        (bytes[offset + 2] << 8) +
        bytes[offset + 3]
    );
}

function readUint32LE(bytes, offset) {
    return (
        bytes[offset] +
        (bytes[offset + 1] << 8) +
        (bytes[offset + 2] << 16) +
        ((bytes[offset + 3] << 24) >>> 0)
    );
}

function asciiAt(bytes, offset, length) {
    let out = '';
    const end = Math.min(bytes.length, offset + length);
    for (let i = offset; i < end; i++) {
        out += String.fromCharCode(bytes[i]);
    }
    return out;
}

function startsWithBytes(bytes, prefix, offset = 0) {
    if (bytes.length - offset < prefix.length) return false;
    for (let i = 0; i < prefix.length; i++) {
        if (bytes[offset + i] !== prefix[i]) return false;
    }
    return true;
}

/**
 * Detect image format from magic bytes.
 * @param {Uint8Array} bytes
 * @returns {'jpeg'|'png'|'webp'|'gif'|'avif'|'unknown'}
 */
export function detectImageFormat(bytes) {
    if (!(bytes instanceof Uint8Array) || bytes.length < 4) return 'unknown';
    if (bytes[0] === 0xff && bytes[1] === 0xd8) return 'jpeg';
    if (startsWithBytes(bytes, PNG_SIGNATURE)) return 'png';
    if (
        bytes.length >= 12 &&
        asciiAt(bytes, 0, 4) === 'RIFF' &&
        asciiAt(bytes, 8, 4) === 'WEBP'
    ) {
        return 'webp';
    }
    if (bytes.length >= 6 && (asciiAt(bytes, 0, 6) === 'GIF87a' || asciiAt(bytes, 0, 6) === 'GIF89a')) {
        return 'gif';
    }
    if (bytes.length >= 12 && asciiAt(bytes, 4, 4) === 'ftyp') {
        const brand = asciiAt(bytes, 8, 4);
        if (brand === 'avif' || brand === 'avis') return 'avif';
    }
    return 'unknown';
}

/**
 * Inspect EXIF / XMP / IPTC / Comment / PNG text metadata without modifying bytes.
 * @param {Uint8Array} bytes
 */
export function inspectImageMetadata(bytes) {
    const format = detectImageFormat(bytes);
    const result = {
        format,
        hasExif: false,
        hasXmp: false,
        hasIptc: false,
        hasComment: false,
        hasPngText: false,
        metadataTags: [],
    };

    if (format === 'jpeg') {
        let pos = 2;
        while (pos < bytes.length - 1) {
            if (bytes[pos] !== 0xff) {
                pos += 1;
                continue;
            }
            while (pos < bytes.length && bytes[pos] === 0xff) {
                pos += 1;
            }
            if (pos >= bytes.length) break;
            const marker = bytes[pos];
            pos += 1;

            if (marker === 0xd9 || marker === 0xda) break; // EOI or SOS
            if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) continue;
            if (pos + 2 > bytes.length) break;

            const segLen = readUint16BE(bytes, pos);
            if (segLen < 2 || pos + segLen > bytes.length) break;

            if (marker === 0xe1) {
                const header = asciiAt(bytes, pos + 2, 29);
                if (header.startsWith('Exif\0\0')) {
                    result.hasExif = true;
                } else if (header.includes('http://ns.adobe.com/xap/1.0/')) {
                    result.hasXmp = true;
                }
            } else if (marker === 0xed) {
                result.hasIptc = true;
            } else if (marker === 0xfe) {
                result.hasComment = true;
            }
            pos += segLen;
        }
    } else if (format === 'png') {
        let pos = 8;
        while (pos + 12 <= bytes.length) {
            const len = readUint32BE(bytes, pos);
            const type = asciiAt(bytes, pos + 4, 4);
            const total = 12 + len;
            if (pos + total > bytes.length) break;

            if (type === 'eXIf') {
                result.hasExif = true;
            } else if (type === 'tEXt' || type === 'zTXt' || type === 'iTXt') {
                result.hasPngText = true;
                if (type === 'iTXt' && asciiAt(bytes, pos + 8, 17).startsWith('XML:com.adobe.xmp')) {
                    result.hasXmp = true;
                }
            }
            pos += total;
            if (type === 'IEND') break;
        }
    } else if (format === 'webp') {
        let pos = 12;
        while (pos + 8 <= bytes.length) {
            const fourcc = asciiAt(bytes, pos, 4);
            const size = readUint32LE(bytes, pos + 4);
            const padded = size + (size % 2);
            if (fourcc === 'EXIF') result.hasExif = true;
            if (fourcc === 'XMP ') result.hasXmp = true;
            pos += 8 + padded;
        }
    }

    if (result.hasExif) result.metadataTags.push('EXIF');
    if (result.hasXmp) result.metadataTags.push('XMP');
    if (result.hasIptc) result.metadataTags.push('IPTC');
    if (result.hasComment) result.metadataTags.push('COM');
    if (result.hasPngText) result.metadataTags.push('PNG-Text');

    return result;
}

/**
 * Losslessly strip APP1-APP15 (EXIF/XMP/IPTC/ICC) and COM segments from a JPEG.
 * Preserves SOI, APP0 (JFIF), quantization/Huffman tables, SOF*, SOS and image data.
 * @param {Uint8Array} bytes
 * @returns {Uint8Array}
 */
export function stripJpegMetadata(bytes) {
    if (detectImageFormat(bytes) !== 'jpeg') {
        throw new Error('Input is not a valid JPEG file.');
    }

    const chunks = [bytes.subarray(0, 2)]; // SOI
    let pos = 2;

    while (pos < bytes.length) {
        if (bytes[pos] !== 0xff) {
            throw new Error(`Invalid JPEG marker alignment at byte ${pos}.`);
        }
        while (pos < bytes.length && bytes[pos] === 0xff) {
            pos += 1;
        }
        if (pos >= bytes.length) break;

        const marker = bytes[pos];
        pos += 1;

        if (marker === 0xd9) {
            chunks.push(new Uint8Array([0xff, 0xd9]));
            break;
        }
        if (marker === 0xda) {
            // SOS: copy marker + remaining entropy-coded stream to EOF
            chunks.push(new Uint8Array([0xff, 0xda]));
            chunks.push(bytes.subarray(pos));
            break;
        }
        if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) {
            chunks.push(new Uint8Array([0xff, marker]));
            continue;
        }
        if (pos + 2 > bytes.length) {
            throw new Error('Truncated JPEG segment length.');
        }

        const segLen = readUint16BE(bytes, pos);
        if (segLen < 2 || pos + segLen > bytes.length) {
            throw new Error('Corrupted JPEG segment length.');
        }

        const shouldStrip = (marker >= 0xe1 && marker <= 0xef) || marker === 0xfe;
        if (!shouldStrip) {
            chunks.push(new Uint8Array([0xff, marker]));
            chunks.push(bytes.subarray(pos, pos + segLen));
        }
        pos += segLen;
    }

    const totalLen = chunks.reduce((sum, c) => sum + c.length, 0);
    const out = new Uint8Array(totalLen);
    let offset = 0;
    for (const c of chunks) {
        out.set(c, offset);
        offset += c.length;
    }
    return out;
}

/**
 * Losslessly strip eXIf, tEXt, zTXt, iTXt, and tIME chunks from a PNG.
 * @param {Uint8Array} bytes
 * @returns {Uint8Array}
 */
export function stripPngMetadata(bytes) {
    if (detectImageFormat(bytes) !== 'png') {
        throw new Error('Input is not a valid PNG file.');
    }

    const chunks = [bytes.subarray(0, 8)];
    let pos = 8;

    while (pos + 12 <= bytes.length) {
        const len = readUint32BE(bytes, pos);
        const type = asciiAt(bytes, pos + 4, 4);
        const total = 12 + len;
        if (pos + total > bytes.length) {
            throw new Error(`Truncated PNG chunk: ${type}`);
        }

        if (!PNG_STRIP_CHUNKS.has(type)) {
            chunks.push(bytes.subarray(pos, pos + total));
        }
        pos += total;
        if (type === 'IEND') break;
    }

    const totalLen = chunks.reduce((sum, c) => sum + c.length, 0);
    const out = new Uint8Array(totalLen);
    let offset = 0;
    for (const c of chunks) {
        out.set(c, offset);
        offset += c.length;
    }
    return out;
}

/**
 * Compute proportional resize dimensions bounded by optional maxWidth / maxHeight.
 * @param {number} srcWidth
 * @param {number} srcHeight
 * @param {number|null|undefined} maxWidth
 * @param {number|null|undefined} maxHeight
 * @returns {{ width: number, height: number }}
 */
export function computeResizeDimensions(srcWidth, srcHeight, maxWidth, maxHeight) {
    if (srcWidth <= 0 || srcHeight <= 0) {
        throw new Error('Source dimensions must be positive.');
    }
    let scale = 1;
    if (maxWidth && maxWidth > 0 && srcWidth > maxWidth) {
        scale = Math.min(scale, maxWidth / srcWidth);
    }
    if (maxHeight && maxHeight > 0 && srcHeight > maxHeight) {
        scale = Math.min(scale, maxHeight / srcHeight);
    }
    return {
        width: Math.max(1, Math.round(srcWidth * scale)),
        height: Math.max(1, Math.round(srcHeight * scale)),
    };
}

/**
 * Format byte count into human-readable string.
 * @param {number} bytes
 * @returns {string}
 */
export function formatBytes(bytes) {
    if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

/**
 * Calculate percentage saved (positive means smaller output).
 * @param {number} originalBytes
 * @param {number} outputBytes
 * @returns {number}
 */
export function calcSavingsPercent(originalBytes, outputBytes) {
    if (!originalBytes || originalBytes <= 0) return 0;
    return Math.round(((originalBytes - outputBytes) / originalBytes) * 100);
}

/**
 * Build output filename with appropriate extension.
 * @param {string} originalName
 * @param {string} outputMime
 * @param {boolean} [strippedOnly=false]
 * @returns {string}
 */
export function buildOutputFilename(originalName, outputMime, strippedOnly = false) {
    const dot = originalName.lastIndexOf('.');
    const base = dot > 0 ? originalName.slice(0, dot) : originalName;
    const extMap = {
        'image/webp': 'webp',
        'image/avif': 'avif',
        'image/jpeg': 'jpg',
        'image/png': 'png',
    };
    const ext = extMap[outputMime] || (dot > 0 ? originalName.slice(dot + 1).toLowerCase() : 'bin');
    const suffix = strippedOnly ? 'clean' : 'min';
    return `${base}.${suffix}.${ext}`;
}
