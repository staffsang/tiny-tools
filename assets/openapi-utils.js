const HTTP_METHODS = [
    'get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace', 'query',
];

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const asObject = (value) => (isObject(value) ? value : {});
const asArray = (value) => (Array.isArray(value) ? value : []);
const hasText = (value) => typeof value === 'string' && value.trim().length > 0;

function stripYamlComment(line) {
    let inSingle = false;
    let inDouble = false;
    for (let i = 0; i < line.length; i += 1) {
        const ch = line[i];
        if (ch === "'" && !inDouble) {
            inSingle = !inSingle;
        } else if (ch === '"' && !inSingle && line[i - 1] !== '\\') {
            inDouble = !inDouble;
        } else if (ch === '#' && !inSingle && !inDouble && (i === 0 || /\s/.test(line[i - 1]))) {
            return line.slice(0, i);
        }
    }
    return line;
}

function parseYamlScalar(raw) {
    const text = raw.trim();
    if (text === '' || text === 'null' || text === '~') return null;
    if (text === 'true') return true;
    if (text === 'false') return false;
    if (/^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(text)) {
        return Number(text);
    }
    if ((text.startsWith('"') && text.endsWith('"')) || (text.startsWith("'") && text.endsWith("'"))) {
        if (text.startsWith('"')) {
            try {
                return JSON.parse(text);
            } catch {
                return text.slice(1, -1);
            }
        }
        return text.slice(1, -1).replace(/''/g, "'");
    }
    if ((text.startsWith('{') && text.endsWith('}')) || (text.startsWith('[') && text.endsWith(']'))) {
        try {
            return JSON.parse(text);
        } catch {
            // Fall through to simple inline collection parsing
            if (text.startsWith('[')) {
                const inner = text.slice(1, -1).trim();
                if (!inner) return [];
                return inner.split(',').map((item) => parseYamlScalar(item));
            }
            const inner = text.slice(1, -1).trim();
            if (!inner) return {};
            const obj = {};
            for (const pair of inner.split(',')) {
                const idx = pair.indexOf(':');
                if (idx !== -1) {
                    const k = parseYamlScalar(pair.slice(0, idx));
                    const v = parseYamlScalar(pair.slice(idx + 1));
                    obj[String(k)] = v;
                }
            }
            return obj;
        }
    }
    return text;
}

function splitKeyValue(content) {
    let inSingle = false;
    let inDouble = false;
    for (let i = 0; i < content.length; i += 1) {
        const ch = content[i];
        if (ch === "'" && !inDouble) {
            inSingle = !inSingle;
        } else if (ch === '"' && !inSingle && content[i - 1] !== '\\') {
            inDouble = !inDouble;
        } else if (ch === ':' && !inSingle && !inDouble) {
            if (i + 1 === content.length || /\s/.test(content[i + 1])) {
                const rawKey = content.slice(0, i).trim();
                const rawVal = content.slice(i + 1).trim();
                return {
                    key: String(parseYamlScalar(rawKey)),
                    val: rawVal,
                };
            }
        }
    }
    return null;
}

function parseSimpleYaml(text) {
    const rawLines = text.replace(/\r\n/g, '\n').split('\n');
    const tokens = [];
    for (const rawLine of rawLines) {
        const cleaned = stripYamlComment(rawLine).replace(/\s+$/, '');
        if (!cleaned.trim() || cleaned.trim() === '---' || cleaned.trim() === '...') continue;
        const indent = cleaned.length - cleaned.trimStart().length;
        tokens.push({ indent, content: cleaned.trim() });
    }
    if (tokens.length === 0) {
        throw new Error('Empty YAML document.');
    }

    let pos = 0;

    function parseBlock(minIndent) {
        if (pos >= tokens.length) return null;
        if (tokens[pos].content.startsWith('- ') || tokens[pos].content === '-') {
            return parseSequence(tokens[pos].indent);
        }
        return parseMapping(tokens[pos].indent);
    }

    function parseSequence(seqIndent) {
        const arr = [];
        while (pos < tokens.length) {
            const tok = tokens[pos];
            if (tok.indent < seqIndent) break;
            if (tok.indent > seqIndent) break;
            if (!(tok.content.startsWith('- ') || tok.content === '-')) break;

            const rest = tok.content === '-' ? '' : tok.content.slice(2).trim();
            pos += 1;

            if (!rest) {
                if (pos < tokens.length && tokens[pos].indent > seqIndent) {
                    arr.push(parseBlock(tokens[pos].indent));
                } else {
                    arr.push(null);
                }
                continue;
            }

            const kv = splitKeyValue(rest);
            if (kv) {
                const itemObj = {};
                const itemIndent = seqIndent + 2;
                if (kv.val === '') {
                    if (pos < tokens.length && tokens[pos].indent > itemIndent) {
                        itemObj[kv.key] = parseBlock(tokens[pos].indent);
                    } else {
                        itemObj[kv.key] = null;
                    }
                } else {
                    itemObj[kv.key] = parseYamlScalar(kv.val);
                }
                while (pos < tokens.length && tokens[pos].indent >= itemIndent) {
                    const sub = tokens[pos];
                    if (sub.indent === itemIndent && (sub.content.startsWith('- ') || sub.content === '-')) {
                        break;
                    }
                    const subKv = splitKeyValue(sub.content);
                    if (!subKv) break;
                    pos += 1;
                    if (subKv.val === '') {
                        if (pos < tokens.length && tokens[pos].indent > sub.indent) {
                            itemObj[subKv.key] = parseBlock(tokens[pos].indent);
                        } else {
                            itemObj[subKv.key] = null;
                        }
                    } else {
                        itemObj[subKv.key] = parseYamlScalar(subKv.val);
                    }
                }
                arr.push(itemObj);
            } else {
                arr.push(parseYamlScalar(rest));
            }
        }
        return arr;
    }

    function parseMapping(mapIndent) {
        const obj = {};
        while (pos < tokens.length) {
            const tok = tokens[pos];
            if (tok.indent < mapIndent) break;
            if (tok.indent > mapIndent) break;
            if (tok.content.startsWith('- ') || tok.content === '-') break;

            const kv = splitKeyValue(tok.content);
            if (!kv) {
                throw new Error(`Invalid YAML line: ${tok.content}`);
            }
            pos += 1;
            if (kv.val === '') {
                if (pos < tokens.length && tokens[pos].indent > mapIndent) {
                    obj[kv.key] = parseBlock(tokens[pos].indent);
                } else {
                    obj[kv.key] = {};
                }
            } else {
                obj[kv.key] = parseYamlScalar(kv.val);
            }
        }
        return obj;
    }

    return parseBlock(tokens[0].indent);
}

export function parseOpenApiInput(text) {
    if (!hasText(text)) {
        throw new Error('Provide a non-empty OpenAPI/Swagger JSON or YAML specification.');
    }

    let parsed;
    try {
        parsed = JSON.parse(text);
    } catch {
        try {
            parsed = parseSimpleYaml(text);
        } catch (err) {
            throw new Error(`Unable to parse specification as JSON or YAML: ${err.message}`);
        }
    }

    if (!isObject(parsed)) {
        throw new Error('Specification root must be a JSON/YAML object.');
    }
    return parsed;
}

export function resolveLocalRef(spec, ref) {
    if (typeof ref !== 'string' || !ref.startsWith('#/')) {
        return { ok: false };
    }
    let pointer;
    try {
        pointer = decodeURIComponent(ref.slice(2));
    } catch {
        return { ok: false };
    }

    let current = spec;
    for (const part of pointer.split('/')) {
        const key = part.replaceAll('~1', '/').replaceAll('~0', '~');
        if (current === null || typeof current !== 'object' || !Object.hasOwn(current, key)) {
            return { ok: false };
        }
        current = current[key];
    }
    return { ok: true, value: current };
}

function resolveIfRef(spec, value) {
    const seen = new Set();
    let current = value;
    while (isObject(current) && typeof current.$ref === 'string' && current.$ref.startsWith('#/')) {
        if (seen.has(current)) return undefined;
        seen.add(current);
        const res = resolveLocalRef(spec, current.$ref);
        if (!res.ok) return undefined;
        current = res.value;
    }
    return current;
}

function responseClass(code, group) {
    return new RegExp(`^${group}(?:[0-9]{2}|XX)$`, 'i').test(String(code));
}

function requiresAuthentication(security) {
    return Array.isArray(security)
        && security.length > 0
        && security.every((alt) => Object.keys(asObject(alt)).length > 0);
}

function collectUnresolvedRefs(rootSpec, node, pointer, findings) {
    if (Array.isArray(node)) {
        node.forEach((item, idx) => collectUnresolvedRefs(rootSpec, item, `${pointer}/${idx}`, findings));
        return;
    }
    if (!isObject(node)) return;

    if (typeof node.$ref === 'string' && node.$ref.startsWith('#/')) {
        const resolved = resolveLocalRef(rootSpec, node.$ref);
        if (!resolved.ok) {
            findings.push({
                code: 'UNRESOLVED_REF',
                severity: 'error',
                message: `Unresolved local $ref pointer "${node.$ref}".`,
                location: pointer || '#',
            });
        }
    }

    for (const [key, value] of Object.entries(node)) {
        if (key === '$ref') continue;
        collectUnresolvedRefs(rootSpec, value, `${pointer}/${key}`, findings);
    }
}

export function lintOpenApiSpec(spec) {
    if (!isObject(spec)) {
        throw new Error('Specification must be an object.');
    }

    const findings = [];
    const info = asObject(spec.info);
    const pathsObj = asObject(spec.paths);
    const pathEntries = Object.entries(pathsObj).filter(([p]) => p.startsWith('/'));

    const isOpenApi3 = hasText(spec.openapi) && /^3\.\d+\.\d+(?:[-+][\w.-]+)?$/.test(spec.openapi);
    const isSwagger2 = spec.swagger === '2.0';
    const specVersion = isOpenApi3 ? spec.openapi : isSwagger2 ? '2.0' : 'unknown';

    if (!isOpenApi3 && !isSwagger2) {
        findings.push({
            code: 'INVALID_SPEC_VERSION',
            severity: 'error',
            message: 'Declare a valid OpenAPI 3.x (openapi) or Swagger 2.0 (swagger: "2.0") version.',
            location: '#',
        });
    }

    if (!isObject(spec.info)) {
        findings.push({
            code: 'MISSING_INFO',
            severity: 'error',
            message: 'Add a top-level info object.',
            location: '#/info',
        });
    } else {
        if (!hasText(info.title)) {
            findings.push({
                code: 'MISSING_INFO_TITLE',
                severity: 'error',
                message: 'Provide an API title in info.title.',
                location: '#/info/title',
            });
        }
        if (!hasText(info.version)) {
            findings.push({
                code: 'MISSING_INFO_VERSION',
                severity: 'error',
                message: 'Provide an API version in info.version.',
                location: '#/info/version',
            });
        }
        if (!hasText(info.description)) {
            findings.push({
                code: 'MISSING_INFO_DESCRIPTION',
                severity: 'warning',
                message: 'Add a description in info.description for better docs and AI discoverability.',
                location: '#/info/description',
            });
        }
    }

    if (!isObject(spec.paths) || pathEntries.length === 0) {
        findings.push({
            code: 'MISSING_PATHS',
            severity: 'warning',
            message: 'Add at least one API path under paths.',
            location: '#/paths',
        });
    }

    let operationCount = 0;
    const seenOperationIds = new Map();

    for (const [apiPath, rawPathItem] of pathEntries) {
        const pathItem = resolveIfRef(spec, rawPathItem);
        if (!isObject(pathItem)) continue;

        for (const method of HTTP_METHODS) {
            if (!isObject(pathItem[method])) continue;
            operationCount += 1;
            const op = pathItem[method];
            const loc = `${method.toUpperCase()} ${apiPath}`;

            if (!hasText(op.operationId)) {
                findings.push({
                    code: 'MISSING_OPERATION_ID',
                    severity: 'warning',
                    message: 'Add a unique operationId for SDK/MCP tool generation.',
                    location: loc,
                });
            } else if (seenOperationIds.has(op.operationId)) {
                findings.push({
                    code: 'DUPLICATE_OPERATION_ID',
                    severity: 'error',
                    message: `Duplicate operationId "${op.operationId}" (already used at ${seenOperationIds.get(op.operationId)}).`,
                    location: loc,
                });
            } else {
                seenOperationIds.set(op.operationId, loc);
            }

            if (!hasText(op.summary)) {
                findings.push({
                    code: 'MISSING_OPERATION_SUMMARY',
                    severity: 'warning',
                    message: 'Add a concise summary for this operation.',
                    location: loc,
                });
            }

            if (!hasText(op.description)) {
                findings.push({
                    code: 'MISSING_OPERATION_DESCRIPTION',
                    severity: 'warning',
                    message: 'Add a description explaining behavior and edge cases.',
                    location: loc,
                });
            }

            const responseCodes = Object.keys(asObject(op.responses));
            if (!responseCodes.some((code) => responseClass(code, 2))) {
                findings.push({
                    code: 'MISSING_SUCCESS_RESPONSE',
                    severity: 'warning',
                    message: 'Document at least one 2xx success response.',
                    location: loc,
                });
            }
            if (!responseCodes.some((code) => code === 'default' || responseClass(code, 4) || responseClass(code, 5))) {
                findings.push({
                    code: 'MISSING_ERROR_RESPONSE',
                    severity: 'warning',
                    message: 'Document at least one 4xx, 5xx, or default error response.',
                    location: loc,
                });
            }

            const effectiveSecurity = Object.hasOwn(op, 'security') ? op.security : spec.security;
            if (!requiresAuthentication(effectiveSecurity)) {
                findings.push({
                    code: 'UNAUTHENTICATED_OPERATION',
                    severity: 'warning',
                    message: 'Operation permits access without declared authentication.',
                    location: loc,
                });
            }
        }
    }

    if (pathEntries.length > 0 && operationCount === 0) {
        findings.push({
            code: 'NO_HTTP_OPERATIONS',
            severity: 'warning',
            message: 'No HTTP operations were found under paths.',
            location: '#/paths',
        });
    }

    collectUnresolvedRefs(spec, spec, '#', findings);

    const errorCount = findings.filter((f) => f.severity === 'error').length;
    const warningCount = findings.filter((f) => f.severity === 'warning').length;
    const score = Math.max(0, Math.min(100, 100 - errorCount * 15 - warningCount * 5));

    return {
        specVersion,
        title: hasText(info.title) ? info.title : '',
        version: hasText(info.version) ? info.version : '',
        pathCount: pathEntries.length,
        operationCount,
        score,
        errorCount,
        warningCount,
        findings,
    };
}

function collectOperationsMap(spec) {
    const map = new Map();
    const pathsObj = asObject(spec.paths);
    for (const [apiPath, rawPathItem] of Object.entries(pathsObj)) {
        if (!apiPath.startsWith('/')) continue;
        const pathItem = resolveIfRef(spec, rawPathItem);
        if (!isObject(pathItem)) continue;

        const pathParams = asArray(pathItem.parameters)
            .map((p) => resolveIfRef(spec, p))
            .filter(isObject);

        for (const method of HTTP_METHODS) {
            if (!isObject(pathItem[method])) continue;
            const op = pathItem[method];
            const opParams = asArray(op.parameters)
                .map((p) => resolveIfRef(spec, p))
                .filter(isObject);

            const mergedParams = new Map();
            for (const p of [...pathParams, ...opParams]) {
                if (hasText(p.name) && hasText(p.in)) {
                    mergedParams.set(`${p.in}:${p.name}`, {
                        name: p.name,
                        in: p.in,
                        required: Boolean(p.required) || p.in === 'path',
                    });
                }
            }

            const responses = new Set(
                Object.keys(asObject(op.responses)).filter((code) => responseClass(code, 2)),
            );

            const reqBody = resolveIfRef(spec, op.requestBody);
            const requestBodyRequired = isObject(reqBody) && Boolean(reqBody.required);

            map.set(`${method.toUpperCase()} ${apiPath}`, {
                method: method.toUpperCase(),
                path: apiPath,
                parameters: mergedParams,
                successResponses: responses,
                requestBodyRequired,
            });
        }
    }
    return map;
}

export function diffOpenApiSpecs(baseSpec, nextSpec) {
    if (!isObject(baseSpec) || !isObject(nextSpec)) {
        throw new Error('Both base and new specifications must be objects.');
    }

    const baseOps = collectOperationsMap(baseSpec);
    const nextOps = collectOperationsMap(nextSpec);
    const changes = [];

    for (const [key, baseOp] of baseOps.entries()) {
        if (!nextOps.has(key)) {
            changes.push({
                code: 'REMOVED_OPERATION',
                breaking: true,
                location: key,
                message: `Operation ${key} was removed.`,
            });
            continue;
        }

        const nextOp = nextOps.get(key);

        for (const [paramKey, nextParam] of nextOp.parameters.entries()) {
            const prevParam = baseOp.parameters.get(paramKey);
            if (nextParam.required && (!prevParam || !prevParam.required)) {
                changes.push({
                    code: 'ADDED_REQUIRED_PARAMETER',
                    breaking: true,
                    location: key,
                    message: `Parameter "${nextParam.name}" (in ${nextParam.in}) became required.`,
                });
            }
        }

        for (const code of baseOp.successResponses) {
            if (!nextOp.successResponses.has(code)) {
                changes.push({
                    code: 'REMOVED_SUCCESS_RESPONSE',
                    breaking: true,
                    location: key,
                    message: `Success response ${code} was removed.`,
                });
            }
        }

        if (nextOp.requestBodyRequired && !baseOp.requestBodyRequired) {
            changes.push({
                code: 'ADDED_REQUIRED_REQUEST_BODY',
                breaking: true,
                location: key,
                message: 'Request body became required.',
            });
        }
    }

    for (const key of nextOps.keys()) {
        if (!baseOps.has(key)) {
            changes.push({
                code: 'ADDED_OPERATION',
                breaking: false,
                location: key,
                message: `New operation ${key} was added.`,
            });
        }
    }

    const breakingCount = changes.filter((c) => c.breaking).length;
    const nonBreakingCount = changes.filter((c) => !c.breaking).length;

    return {
        breakingCount,
        nonBreakingCount,
        changes,
    };
}
