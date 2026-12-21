// Recipes are the only shared state. The browser owns the image and its orientation.
export const MAX_VARIANTS = 3;
export const MAX_UNDO = 20;

const slots = Array.from({ length: MAX_VARIANTS }, (_, i) => String(i + 1));

export function recipeBases(catalog) {
    return ['current', 'original', ...slots, ...catalog.presets.map(preset => preset.id)];
}

function requireRecord(value, allowed) {
    if (!value || typeof value !== 'object' || Object.getPrototypeOf(value) !== Object.prototype ||
        Object.keys(value).some(key => !allowed.has(key))) {
        throw new Error('Expected an object containing only supported fields.');
    }
}

function requireSelection(index, variants) {
    if (!Number.isInteger(index) || index < 1 || index > variants.length) {
        throw new Error('Choose an existing variant by its one-based number.');
    }
}

function checkValue(row, value, catalog) {
    if (!Number.isFinite(value)) throw new Error('Control values must be finite numbers.');
    if (row.key === 'meltLineHeight' && value === catalog.neutral.meltLineHeight) return;
    if (row.key === 'pixelSize' && value !== 0 && value < catalog.minPixelSize) {
        throw new Error(`Pixel size must be zero or at least ${catalog.minPixelSize}.`);
    }
    // Decimal steps like 0.01 can miss an integer tick by a few binary ulps.
    const ticks = (value - row.min) / row.step;
    if (value < row.min || value > row.max ||
        Math.abs(ticks - Math.round(ticks)) > 1e-9 ||
        (Number.isInteger(row.step) && !Number.isInteger(value))) {
        throw new Error(`${row.key} requires ${row.min} to ${row.max} in steps of ${row.step}.`);
    }
}

const applyFields = new Set(['revision', 'variants', 'adjustments', 'selected']);
const variantFields = new Set(['base', 'adjustments']);

export function createSession(catalog) {
    const rows = new Map(catalog.rows.map(row => [row.key, row]));
    const presets = new Map(catalog.presets.map(preset => [preset.id, preset]));
    presets.set('original', { id: 'original', name: 'Original', settings: catalog.neutral });
    const history = [];
    let revision = 0;
    let state = {
        variants: ['soft-tape', 'broken-tv', 'neon-hold'].map(id => presets.get(id)),
        selected: 2,
    };

    function snapshot() {
        const variants = state.variants.map(({ name, settings }) => ({ name, settings: { ...settings } }));
        return { revision, selected: state.selected, variants };
    }

    function requireRevision(expected) {
        if (expected !== revision) throw new Error('Read the current revision before editing.');
    }

    // Resolve every base against the same prior state. No partially validated
    // replacement can change what a later numbered reference points to.
    function resolve(base) {
        if (base === 'current') return state.variants[state.selected - 1];
        if (slots.includes(base)) {
            const index = Number(base);
            requireSelection(index, state.variants);
            return state.variants[index - 1];
        }
        if (!presets.has(base)) throw new Error('Use a preset ID, original, current or an existing variant number.');
        return presets.get(base);
    }

    function adjust(recipe, adjustments) {
        requireRecord(adjustments, rows);
        const entries = Object.entries(adjustments);
        if (!entries.length) throw new Error('Supply at least one adjustment.');
        const settings = { ...recipe.settings };
        for (const [key, value] of entries) {
            checkValue(rows.get(key), value, catalog);
            settings[key] = value;
        }
        const original = presets.get(recipe.id);
        if (Object.keys(settings).every(key => settings[key] === original.settings[key])) return original;
        const name = recipe.id === 'original' ? 'Custom' : original.name + ' *';
        return { id: recipe.id, name, settings };
    }

    function commit(variants, selected) {
        requireSelection(selected, variants);
        history.push(state);
        if (history.length > MAX_UNDO) history.shift();
        state = { variants, selected };
        revision++;
        return snapshot();
    }

    function apply(args) {
        requireRecord(args, applyFields);
        requireRevision(args.revision);
        if (Object.hasOwn(args, 'variants') === Object.hasOwn(args, 'adjustments')) {
            throw new Error('Supply either variants or adjustments.');
        }
        if (Object.hasOwn(args, 'variants')) {
            if (!Array.isArray(args.variants) || !args.variants.length || args.variants.length > MAX_VARIANTS) {
                throw new Error(`Supply one to ${MAX_VARIANTS} variants.`);
            }
            const variants = Array.from(args.variants, item => {
                requireRecord(item, variantFields);
                const recipe = resolve(item.base);
                return Object.hasOwn(item, 'adjustments') ? adjust(recipe, item.adjustments) : recipe;
            });
            return commit(variants, Object.hasOwn(args, 'selected') ? args.selected : 1);
        }
        const selected = Object.hasOwn(args, 'selected') ? args.selected : state.selected;
        requireSelection(selected, state.variants);
        const variants = state.variants.slice();
        variants[selected - 1] = adjust(variants[selected - 1], args.adjustments);
        return commit(variants, selected);
    }

    function select(index, expected) {
        requireRevision(expected);
        requireSelection(index, state.variants);
        if (index === state.selected) return snapshot();
        return commit(state.variants, index);
    }

    function undo(expected) {
        requireRevision(expected);
        if (!history.length) throw new Error('No earlier settings to restore.');
        state = history.pop();
        revision++;
        return snapshot();
    }

    return { snapshot, apply, select, undo };
}
