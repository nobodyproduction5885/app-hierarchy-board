import { isRecord, fail, inspectJSON } from './model.mjs';
// Deliberately fail closed. This is a documented safe subset, not a claim of full
// Draft 2020-12 compliance. Unsupported vocabulary is rejected before validation.
const allowed = new Set(['$schema', '$id', '$ref', '$defs', 'definitions', 'title', 'description', 'default', 'examples', 'type', 'properties', 'required', 'additionalProperties', 'items', 'minItems', 'maxItems', 'uniqueItems', 'minLength', 'maxLength', 'minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum', 'multipleOf', 'enum', 'const', 'allOf', 'anyOf', 'oneOf', 'not']);
const types = new Set(['object', 'array', 'string', 'integer', 'number', 'boolean', 'null']);
export function checkSchema(schema) {
    inspectJSON(schema);
    let visited = 0;
    const walk = (s, depth = 0) => {
        if (typeof s === 'boolean')
            return;
        if (!isRecord(s) || depth > 32 || ++visited > 10000)
            fail('INVALID_SCHEMA', 'The schema is invalid or too complex.');
        for (const key of Object.keys(s))
            if (!allowed.has(key))
                fail('UNSUPPORTED_SCHEMA', `The schema keyword “${key}” is not supported in this release. No data was accepted or changed.`);
        if (s.$schema && !['https://json-schema.org/draft/2020-12/schema', 'http://json-schema.org/draft-07/schema#', 'https://json-schema.org/draft-07/schema'].includes(s.$schema))
            fail('UNSUPPORTED_SCHEMA', 'Use the supported Draft 2020-12 / Draft 7 subset.');
        if (s.$ref !== undefined && (typeof s.$ref !== 'string' || !s.$ref.startsWith('#/')))
            fail('EXTERNAL_REF', 'Only local #/ schema references are allowed.');
        if (s.type !== undefined && !(Array.isArray(s.type) ? s.type : [s.type]).every(t => types.has(t)))
            fail('INVALID_SCHEMA', 'Unknown schema type.');
        if (s.required !== undefined && (!Array.isArray(s.required) || s.required.some(k => typeof k !== 'string')))
            fail('INVALID_SCHEMA', 'required must be an array of property names.');
        if (s.enum !== undefined && (!Array.isArray(s.enum) || !s.enum.length))
            fail('INVALID_SCHEMA', 'enum must be a nonempty array.');
        for (const key of ['minItems', 'maxItems', 'minLength', 'maxLength'])
            if (s[key] !== undefined && (!Number.isInteger(s[key]) || s[key] < 0))
                fail('INVALID_SCHEMA', `${key} must be a nonnegative integer.`);
        for (const key of ['minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum', 'multipleOf'])
            if (s[key] !== undefined && (!Number.isFinite(s[key]) || (key === 'multipleOf' && s[key] <= 0)))
                fail('INVALID_SCHEMA', `${key} is not a valid numeric bound.`);
        if (s.uniqueItems !== undefined && typeof s.uniqueItems !== 'boolean')
            fail('INVALID_SCHEMA', 'uniqueItems must be a boolean.');
        for (const key of ['properties', '$defs', 'definitions'])
            if (s[key] !== undefined) {
                if (!isRecord(s[key]))
                    fail('INVALID_SCHEMA', `${key} must be an object.`);
                for (const child of Object.values(s[key]))
                    walk(child, depth + 1);
            }
        for (const key of ['items', 'additionalProperties', 'not'])
            if (s[key] !== undefined)
                walk(s[key], depth + 1);
        for (const key of ['allOf', 'anyOf', 'oneOf'])
            if (s[key] !== undefined) {
                if (!Array.isArray(s[key]) || !s[key].length)
                    fail('INVALID_SCHEMA', `${key} must be a nonempty array.`);
                s[key].forEach(child => walk(child, depth + 1));
            }
    };
    walk(schema);
    return schema;
}
export function validateSchemaData(schema, value) {
    checkSchema(schema);
    const errors = [];
    let checks = 0;
    const equality = (a, b) => JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));
    const canonical = x => Array.isArray(x) ? x.map(canonical) : isRecord(x) ? Object.fromEntries(Object.keys(x).sort().map(k => [k, canonical(x[k])])) : x;
    function visit(s, data, path, depth, sink) {
        if (++checks > 100000 || depth > 48)
            fail('SCHEMA_LIMIT', 'Schema validation exceeded its complexity limit.');
        if (s === true)
            return;
        if (s === false) {
            sink.push(`${path}: value is not permitted`);
            return;
        }
        const error = text => { if (sink.length < 30)
            sink.push(`${path}: ${text}`); };
        if (s.$ref) {
            const keys = s.$ref.slice(2).split('/').map(k => k.replaceAll('~1', '/').replaceAll('~0', '~'));
            let ref = schema;
            for (const k of keys) {
                if (!isRecord(ref) || !Object.prototype.hasOwnProperty.call(ref, k))
                    fail('INVALID_SCHEMA', `Missing local reference ${s.$ref}`);
                ref = ref[k];
            }
            visit(ref, data, path, depth + 1, sink);
        }
        if (s.type) {
            const matches = t => t === 'null' ? data === null : t === 'object' ? isRecord(data) : t === 'array' ? Array.isArray(data) : t === 'integer' ? Number.isInteger(data) : t === 'number' ? typeof data === 'number' && Number.isFinite(data) : typeof data === t;
            if (!(Array.isArray(s.type) ? s.type : [s.type]).some(matches)) {
                error(`expected ${Array.isArray(s.type) ? s.type.join(' or ') : s.type}`);
                return;
            }
        }
        if (s.enum && !s.enum.some(x => equality(x, data)))
            error('value is not in the allowed set');
        if (Object.prototype.hasOwnProperty.call(s, 'const') && !equality(s.const, data))
            error('value does not equal the required constant');
        if (isRecord(data)) {
            for (const key of s.required || [])
                if (!Object.prototype.hasOwnProperty.call(data, key))
                    error(`missing required property “${key}”`);
            for (const [key, item] of Object.entries(data)) {
                if (s.properties && Object.prototype.hasOwnProperty.call(s.properties, key))
                    visit(s.properties[key], item, `${path}.${key}`, depth + 1, sink);
                else if (s.additionalProperties === false)
                    error(`unknown property “${key}”`);
                else if (isRecord(s.additionalProperties))
                    visit(s.additionalProperties, item, `${path}.${key}`, depth + 1, sink);
            }
        }
        if (Array.isArray(data)) {
            if (s.minItems !== undefined && data.length < s.minItems)
                error(`requires at least ${s.minItems} items`);
            if (s.maxItems !== undefined && data.length > s.maxItems)
                error(`allows at most ${s.maxItems} items`);
            if (s.uniqueItems && new Set(data.map(x => JSON.stringify(canonical(x)))).size !== data.length)
                error('items must be unique');
            if (s.items !== undefined)
                data.forEach((item, i) => visit(s.items, item, `${path}[${i}]`, depth + 1, sink));
        }
        if (typeof data === 'string') {
            const length = [...data].length;
            if (s.minLength !== undefined && length < s.minLength)
                error(`requires at least ${s.minLength} characters`);
            if (s.maxLength !== undefined && length > s.maxLength)
                error(`allows at most ${s.maxLength} characters`);
        }
        if (typeof data === 'number') {
            if (s.minimum !== undefined && data < s.minimum)
                error(`must be ≥ ${s.minimum}`);
            if (s.maximum !== undefined && data > s.maximum)
                error(`must be ≤ ${s.maximum}`);
            if (s.exclusiveMinimum !== undefined && data <= s.exclusiveMinimum)
                error(`must be > ${s.exclusiveMinimum}`);
            if (s.exclusiveMaximum !== undefined && data >= s.exclusiveMaximum)
                error(`must be < ${s.exclusiveMaximum}`);
            if (s.multipleOf !== undefined && Math.abs(data / s.multipleOf - Math.round(data / s.multipleOf)) > 1e-10)
                error(`must be a multiple of ${s.multipleOf}`);
        }
        for (const sub of s.allOf || [])
            visit(sub, data, path, depth + 1, sink);
        for (const keyword of ['anyOf', 'oneOf'])
            if (s[keyword]) {
                const valid = s[keyword].filter(sub => { const local = []; visit(sub, data, path, depth + 1, local); return !local.length; }).length;
                if (keyword === 'anyOf' ? valid === 0 : valid !== 1)
                    error(`does not satisfy ${keyword}`);
            }
        if (s.not !== undefined) {
            const local = [];
            visit(s.not, data, path, depth + 1, local);
            if (!local.length)
                error('matches a prohibited schema');
        }
    }
    visit(schema, value, '$', 0, errors);
    if (errors.length)
        fail('SCHEMA_VALIDATION', `The data does not match the schema. ${errors[0]}`, errors);
    return true;
}
