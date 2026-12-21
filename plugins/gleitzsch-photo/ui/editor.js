'use strict';

const $ = id => document.getElementById(id);
const previewEdge = 768;
const preview = $('preview');
const worker = new Worker('/render.js');
const link = globalThis.gleitzschLink;
let connected = false;
let revision = -1;
let variants = [];
let selected = 1;
let original = false;
let photo = null;
let importID = 0;
let loading = false;
let rendering = null;
let pendingExport = null;
let saving = false;
let failed = false;

function notice(message = '') {
    $('error').textContent = message;
    $('error').hidden = !message;
}

function connection(online) {
    connected = online;
    $('connection').dataset.online = String(online);
    $('connection').textContent = online ? 'MCP подключён' : 'MCP отключён';
    $('offline').hidden = online;
}

function pixelsOf(image, width, height) {
    const scratch = document.createElement('canvas');
    scratch.width = width;
    scratch.height = height;
    const context = scratch.getContext('2d');
    context.imageSmoothingQuality = 'high';
    context.drawImage(image, 0, 0, width, height);
    const pixels = context.getImageData(0, 0, width, height);
    scratch.width = 0;
    return pixels;
}

function put(canvas, image) {
    canvas.width = image?.width ?? 1;
    canvas.height = image?.height ?? 1;
    if (image) canvas.getContext('2d').putImageData(image, 0, 0);
}

function pictureSize({ width, height }) {
    return width + ' × ' + height;
}

// Show the control's precision without modifying the underlying recipe.
function displayNumber(value) {
    return String(Number(value.toFixed(4)));
}

// Compare the selected recipe to its factory base. Retain edits back to zero,
// which a list of non-neutral settings alone would hide.
function showParameters(frame) {
    const preset = looks.presets.find(item => item.name === frame.name.replace(/ \*$/, ''));
    const base = preset?.settings ?? looks.neutral;
    const edits = [];
    const defaults = [];
    for (const { key, title } of looks.rows) {
        const value = frame.settings[key];
        const changed = Math.fround(value) !== Math.fround(base[key]);
        if (!changed && key !== 'effectMix' && Math.fround(value) === Math.fround(looks.neutral[key])) continue;
        const row = document.createElement('div');
        const label = document.createElement('dt');
        label.textContent = title;
        const display = document.createElement('dd');
        if (changed) {
            row.className = 'adjusted';
            const old = document.createElement('s');
            old.textContent = displayNumber(base[key]);
            display.append(old);
        }
        display.append(displayNumber(value));
        row.append(label, display);
        (changed ? edits : defaults).push(row);
    }
    $('parameters').hidden = false;
    $('parameters').querySelector('summary').textContent = 'Параметры варианта' +
        (edits.length ? ' · изменено ' + edits.length : '');
    $('values').replaceChildren(...edits, ...defaults);
}

function refresh() {
    const current = variants[selected - 1];
    const showSource = original || !current?.image;
    const progress = failed ? '' : loading ? 'Открываем фото…' :
        !current ? 'Ждём настройки…' : !photo || original ? '' :
        current.error ? 'Не удалось обработать фото. Выберите другой вариант.' :
        !current.image ? 'Применяем эффект…' : '';
    $('progress').textContent = progress;
    $('progress').hidden = !progress;
    $('open').disabled = saving;
    $('original').disabled = !current?.image || loading;
    $('original').setAttribute('aria-pressed', String(original));
    $('caption').textContent = original ? 'Оригинал' : current ? selected + ' / ' + current.name : 'Предпросмотр';
    preview.setAttribute('aria-label', $('caption').textContent);
    put(preview, showSource ? photo?.draft : current.image);
    $('count').textContent = variants.length ? selected + ' из ' + variants.length : '';
    for (const [i, frame] of variants.entries()) {
        frame.button.setAttribute('aria-pressed', String(i + 1 === selected));
    }
    $('save').disabled = !current?.image || original || saving || loading || !!current.limit || failed;
    $('save').querySelector('span').textContent = saving ? 'Сохраняем…' : 'Сохранить PNG';
    $('save-preview').hidden = !current?.limit;
    $('save-preview').disabled = original || saving || loading;
    $('resolution').classList.toggle('warning', !!current?.limit);
    $('resolution').textContent = !photo ? '' : current?.limit
        ? 'Для этого эффекта предел ' + current.limit.toLocaleString('ru-RU') + ' пикселей. Можно сохранить превью.'
        : original ? 'Вернитесь к варианту для экспорта.'
        : 'PNG · ' + pictureSize(photo.image) + (photo.draft.width !== photo.image.width
            ? '. На полном размере детали эффекта могут отличаться.' : '');
}

// Submit one render at a time, always prioritizing the current selection.
// A new source or changed recipe drops the old frame instead of painting a stale result.
function schedule() {
    if (failed || rendering || !photo || loading) return;
    if (pendingExport) {
        const { frame, number } = pendingExport;
        pendingExport = null;
        try {
            const { width, height } = photo.image;
            submit(frame, pixelsOf(photo.image, width, height), true, number);
        } catch {
            rendering = null;
            void download(null, number);
        }
        return;
    }
    if (saving) return;
    const frame = [variants[selected - 1], ...variants].find(item => item && !item.image && !item.error);
    if (frame) submit(frame, photo.draft, false);
}

function submit(frame, input, full, number) {
    const { width, height } = input;
    const { width: fullWidth, height: fullHeight } = photo.image;
    const settings = { ...frame.settings, vertical: fullWidth <= fullHeight };
    if (!full && settings.pixelSize >= looks.minPixelSize) {
        // Match the still renderer's Fast Fit scaling without modifying the saved recipe.
        settings.pixelSize = Math.max(looks.minPixelSize, Math.round(settings.pixelSize * width / fullWidth));
    }
    const pixels = new Uint8Array(full ? input.data.buffer : input.data.buffer.slice(0));
    rendering = { frame, width, height, full, number };
    worker.postMessage({ width, height, fullWidth, fullHeight, settings, pixels }, [pixels.buffer]);
}

worker.onmessage = ({ data }) => {
    const { frame, width, height, full, number } = rendering;
    rendering = null;
    const image = data.result && new ImageData(new Uint8ClampedArray(data.result.buffer), width, height);
    if (full) {
        void download(image, number);
        return;
    }
    if (variants.includes(frame)) {
        frame.limit = data.limit;
        frame.error = data.error;
        frame.image = image;
        put(frame.button.querySelector('canvas'), image);
        if (!image) frame.button.querySelector('small').textContent = 'Ошибка';
        refresh();
    }
    schedule();
};

worker.onerror = () => {
    failed = true;
    saving = false;
    pendingExport = null;
    rendering = null;
    refresh();
    notice('Не удалось запустить движок эффектов. Попросите ChatGPT снова открыть Gleitzsch.');
};

function newFrame({ settings, name }, index) {
    const button = $('variant').content.firstElementChild.cloneNode(true);
    button.querySelector('strong').textContent = name;
    button.querySelector('.number').textContent = index + 1;
    const mix = 'Mix ' + Math.round(settings.effectMix * 100) + '%';
    button.querySelector('small').textContent = settings.rawColorBlocks > 0
        ? 'Блоки ' + Math.round(settings.blockFraction * 100) + '% · ' + mix : mix;
    button.onclick = async () => {
        const changed = selected !== index + 1;
        original = false;
        selected = index + 1;
        showParameters(variants[index]);
        refresh();
        schedule();
        if (!changed || !connected) return;
        try {
            await link.select(selected, revision);
        } catch {
            notice('Выбор не передан в ChatGPT. Проверьте подключение и повторите выбор.');
        }
    };
    return { settings, name, button };
}

function applyState(state, replace = false) {
    if (!replace && state.revision <= revision) return;
    revision = state.revision;
    selected = state.selected;
    original = false;
    variants = state.variants.map((variant, index) => {
        const previous = variants[index];
        return !replace && previous?.name === variant.name &&
            JSON.stringify(previous.settings) === JSON.stringify(variant.settings)
            ? previous : newFrame(variant, index);
    });
    $('variants').replaceChildren(...variants.map(frame => frame.button));
    if (variants.length) showParameters(variants[selected - 1]);
    const settings = variants[selected - 1]?.settings;
    $('prompt').textContent = settings?.tear ? '«Подними разрыв чуть выше, остальное оставь»'
        : settings?.rawColorBlocks ? '«Оставь половину блоков и добавь разрыв в верхней трети»'
        : variants.length > 1 ? '«Возьми второй вариант, убери шум и оставь половину эффекта»'
        : '«Покажи три варианта с эффектом старой кассеты»';
    refresh();
    schedule();
}

async function openPhoto(file) {
    if (saving) return;
    const id = ++importID;
    loading = true;
    notice();
    refresh();
    let image;
    try {
        const blob = file ?? await fetch('/starter.jpg').then(response => response.blob());
        if (blob.size > 128 * 1024 * 1024 || !['image/jpeg', 'image/png', 'image/webp'].includes(blob.type)) {
            throw new Error();
        }
        image = await createImageBitmap(blob, { imageOrientation: 'from-image' });
        if (id !== importID) return;
        const { width, height } = image;
        const scale = Math.min(1, previewEdge / Math.max(width, height));
        if (width * height > 24000000 || Math.max(width, height) > 30000 || Math.min(width, height) * scale < 2) {
            notice('Выберите фото до 24 Мп и 30 000 пикселей по стороне. Короткая сторона превью должна быть не меньше 2 пикселей.');
            return;
        }
        const draft = pixelsOf(image, Math.round(width * scale), Math.round(height * scale));
        photo?.image.close();
        photo = { image, draft };
        image = null;
        $('size').textContent = (file ? 'Фото' : 'Пример') + ' · ' + pictureSize(photo.image);
        $('draft').textContent = 'Превью · ' + pictureSize(draft);
        applyState({ revision, selected, variants }, true);
    } catch {
        if (id === importID) notice('Не удалось открыть фото. Выберите JPEG, PNG или WebP до 128 МБ.');
    } finally {
        image?.close();
        if (id === importID) {
            loading = false;
            refresh();
            schedule();
        }
    }
}

async function download(image, number) {
    try {
        if (!image) throw new Error();
        const canvas = document.createElement('canvas');
        put(canvas, image);
        const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
        if (!blob) throw new Error();
        const link = document.createElement('a');
        link.href = URL.createObjectURL(blob);
        link.download = 'Gleitzsch-' + number + '.png';
        link.click();
        setTimeout(() => URL.revokeObjectURL(link.href), 30000);
    } catch {
        notice('Не удалось сохранить PNG. Попробуйте фото меньшего размера.');
    } finally {
        saving = false;
        refresh();
        schedule();
    }
}

$('save').onclick = () => {
    const frame = variants[selected - 1];
    notice();
    saving = true;
    refresh();
    if (photo.draft.width === photo.image.width && photo.draft.height === photo.image.height) {
        void download(frame.image, selected);
    } else {
        pendingExport = { frame, number: selected };
        schedule();
    }
};
$('save-preview').onclick = () => {
    saving = true;
    refresh();
    void download(variants[selected - 1].image, selected);
};

$('original').onclick = () => {
    original = !original;
    refresh();
};
$('open').onclick = () => $('file').click();
$('file').onchange = () => {
    const file = $('file').files[0];
    $('file').value = '';
    if (file) void openPhoto(file);
};
window.ondragover = event => {
    event.preventDefault();
    $('drop').hidden = saving || !event.dataTransfer.types.includes('Files');
};
window.ondragleave = event => {
    if (!event.relatedTarget) $('drop').hidden = true;
};
window.ondrop = event => {
    event.preventDefault();
    $('drop').hidden = true;
    if (event.dataTransfer.files[0]) void openPhoto(event.dataTransfer.files[0]);
};

$('version').textContent = looks.version;
link.start(applyState, connection);
void openPhoto();
