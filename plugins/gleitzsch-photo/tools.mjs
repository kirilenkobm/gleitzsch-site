import { randomBytes } from 'node:crypto';
import { createViewer, launchBrowser } from './loopback.mjs';
import { createSession, MAX_UNDO, MAX_VARIANTS, recipeBases } from './recipes.mjs';

const record = (properties, required = []) => ({ type: 'object', additionalProperties: false, properties, required });
const session = { type: 'string', description: 'Edit handle returned by gleitzsch_open.' };
const revision = { type: 'integer', minimum: 0, description: 'Latest revision from state or last edit.' };
const selected = { type: 'integer', minimum: 1, maximum: MAX_VARIANTS };
const adjustments = {
    type: 'object', additionalProperties: { type: 'number' }, minProperties: 1,
    description: 'Absolute numeric controls by key. For example {"blockFraction":0.5} or {"tear":0.6,"tearPosition":0.35}. See gleitzsch_catalog for keys and ranges.',
};

function describe(catalog) {
    const variants = {
        type: 'array', minItems: 1, maxItems: MAX_VARIANTS,
        items: record({ base: { type: 'string', enum: recipeBases(catalog) }, adjustments }, ['base']),
        description: 'New comparison set. Each base is a preset ID, original, current or a prior one-based slot string.',
    };
    const tool = (name, description, inputSchema, readOnlyHint = false) => ({
        name: 'gleitzsch_' + name, description, inputSchema,
        annotations: { readOnlyHint, destructiveHint: false, openWorldHint: false },
    });
    return [
        tool('catalog', 'List still presets, control groups and keys, or request details for specific keys. No user media.',
            record({ keys: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: catalog.rows.length } }), true),
        tool('open', 'Open a new local Gleitzsch photo editor in the Mac default browser. Choose a photo in that tab. ' +
            'Optional initial recipes. For follow-up edits use the existing session, do not reopen.',
            record({ variants, selected })),
        tool('state', 'Read current variants, selected slot, connection and revision. No pixels or filename. Check before relative edits.',
            record({ session }, ['session']), true),
        tool('edit', 'Change only named controls on current/selected slot, replace the comparison with variants, or just select a slot. ' +
            'Neon Hold fewer blocks: lower blockFraction, keeping rawColorBlocks. Higher tear: lower tearPosition with tear active.',
            record({ session, revision, selected, adjustments, variants }, ['session', 'revision'])),
        tool('undo', 'Undo one recipe or selection change in this session. Up to ' + MAX_UNDO + ' steps.',
            record({ session, revision }, ['session', 'revision'])),
        tool('close', 'Disconnect the local editor and discard its recipe history when requested. Does not close the browser tab.',
            record({ session, revision }, ['session', 'revision'])),
    ];
}

function catalogInfo(catalog, keys) {
    if (keys !== undefined) {
        const rows = new Map(catalog.rows.map(row => [row.key, row]));
        if (!Array.isArray(keys) || !keys.length || keys.length > rows.size || keys.some(k => !rows.has(k))) {
            throw new Error('Request valid control keys from the catalog.');
        }
        return { controls: keys.map(k => ({ ...rows.get(k), default: catalog.neutral[k] })) };
    }
    return {
        version: catalog.version,
        presets: catalog.presets.map(({ id, name }) => ({ id, name })),
        controls: [{ title: 'Mix', keys: ['effectMix'] }, ...catalog.groups],
        palettes: catalog.palettes,
        guidance: 'Use keys for bounds and dependencies. Pixel size is off at 0, then even from 4. ' +
            'Lower blockFraction for fewer Neon Hold blocks. tearPosition increases downward.',
    };
}

function summarize(catalog, id, entry) {
    const { revision, selected, variants } = entry.recipes.snapshot();
    return {
        session: id, revision, selected, editorRecentlyConnected: entry.viewer.connected(),
        variants: variants.map(({ name, settings }, index) => {
            const values = { effectMix: settings.effectMix };
            for (const { key } of catalog.rows) {
                if (settings[key] !== catalog.neutral[key]) values[key] = settings[key];
            }
            if (settings.rawColorBlocks) values.blockFraction = settings.blockFraction;
            if (settings.tear) values.tearPosition = settings.tearPosition;
            return { slot: index + 1, name, values };
        }),
    };
}

export function createTools(catalog, launch = launchBrowser) {
    const sessions = new Map();
    const tools = describe(catalog);

    async function call(name, args) {
        const tool = tools.find(t => t.name === name);
        if (!tool || !args || typeof args !== 'object' || Array.isArray(args) ||
            Object.keys(args).some(key => !Object.hasOwn(tool.inputSchema.properties, key)) ||
            tool.inputSchema.required.some(key => !Object.hasOwn(args, key))) {
            throw new Error('Check tool name and supported arguments.');
        }
        if (name === 'gleitzsch_catalog') return catalogInfo(catalog, args.keys);
        if (name === 'gleitzsch_open') {
            if (sessions.size >= 8) throw new Error('Close an unused Gleitzsch session first.');
            const recipes = createSession(catalog);
            if (args.variants !== undefined) recipes.apply({ revision: 0, ...args });
            else if (args.selected !== undefined) recipes.select(args.selected, 0);
            const id = randomBytes(8).toString('hex');
            let viewer;
            try {
                viewer = await createViewer(recipes);
                await launch(viewer.url);
            } catch {
                viewer?.close();
                throw new Error('Cannot open the local editor. Check local macOS execution and the default browser.');
            }
            const entry = { recipes, viewer };
            sessions.set(id, entry);
            return summarize(catalog, id, entry);
        }
        const { session: id, ...edit } = args;
        const entry = sessions.get(id);
        if (!entry) throw new Error('This local session is no longer available. Open a new one and reselect the photo.');
        const { recipes, viewer } = entry;
        switch (name) {
            case 'gleitzsch_state':
                return summarize(catalog, id, entry);
            case 'gleitzsch_edit':
                if (edit.variants === undefined && edit.adjustments === undefined) recipes.select(edit.selected, edit.revision);
                else recipes.apply(edit);
                break;
            case 'gleitzsch_undo':
                recipes.undo(edit.revision);
                break;
            case 'gleitzsch_close':
                if (edit.revision !== recipes.snapshot().revision) throw new Error('Read the current revision before closing.');
                viewer.close();
                sessions.delete(id);
                return { closed: true };
        }
        viewer.notify();
        return summarize(catalog, id, entry);
    }

    function close() {
        for (const { viewer } of sessions.values()) viewer.close();
        sessions.clear();
    }

    return { tools, call, close };
}
