# Gleitzsch

An experimental camera, photo and video editor somewhere between an app and an art project.

![Glitched still: glowing digits on a dark frame with purple scan bars](assets/glitch-still.jpg)

Point, distort, keep something strange. Whatever you make is part of the project. **Random** explores the effects for you; **Custom** lets you take control.

No AI, just decades-old signal-processing algorithms running on your device’s CPU and GPU. Photos, videos and sound stay on your device. Special thanks to Fourier for the mathematics. Sorry about what we're doing with it.

**iOS:** currently in administrative limbo with Apple, waiting to be able to offer a TestFlight beta. There is no date yet.

**Web:** the **[photo and video editor](https://gleitzsch.com/editor/)** (version 4.10.18) runs on your computer in a WebGPU-capable browser. Open or drop a JPEG/PNG photo or a supported MP4/MOV/WebM video. Photos retain Random, PNG frame saving and silent preview recording. Videos up to 10 minutes loop through the same seeded Random sequence; roll the dice for a new sequence, choose a preset or use the same manual controls. Download processes the whole video into a 30 fps H.264 MP4, keeping one supported source soundtrack unless you turn Keep sound off. The preview is muted. Video input has a 2 GiB limit and output a 256 MiB limit; longer-than-10-minute files are rejected without trimming. Codec support and export speed depend on the browser and device. Fractals grows self-similar curls from image details, with adjustable strength/detail and its own Random frequency. Random settings controls how often each effect group appears. Custom → Pixel offers Size and five palettes: Classic, Arcade, Quest (DawnBringer 32), Candy (Sweetie 16) and Ember 32. Phosphor adds broken contours, coarse RGB cells, soft light and dense uneven shadow grain, with four controls in Custom → Phosphor. Cell size ranges from 7 to 15 and starts at 7; soft light transitions and uneven grain are built in. The new Cathode Fever preset keeps more of your photograph and uses larger glowing cells; the original Phosphor preset stays the same. Its cells, glow and screen grain now use WebGPU acceleration; the native apps use the optimized CPU renderer. It participates in Random by default. Custom → RAW damage has five independent controls: Restart errors, Row errors, Bit flips, Stuck bit and Calibration. All five at zero bypass the effect. RAW damage participates in Random by default, sometimes selecting one or two faults at 4–32%. Set RAW damage to Off in Random settings to preserve your manual values. Forgotten Game combines Ember 32 pixels, muted colour and wide CRT scan lines, with Line size available in Custom → CRT. Soft Tape now adds stronger color trails and glow with a short afterglow; Ember 32 combines deep shadows and ordered color transitions. For photos, use Fullscreen or F to watch Random without editor panels; Esc returns to editing. Save a photo frame as a new PNG or record its moving preview as a silent MP4/H.264 clip, up to 10 minutes with a 256 MiB encoded-data limit. Your photos, videos, sound, text and edits stay on your device. Imported-video editing is a Web feature; native camera and photo-editor workflows retain their current behavior.

**Android:** an early **alpha 4.10.17 (36)** is available as a direct APK download: **30.2 MB · Android 10+ · ARM64**. It is not on Google Play yet. Custom → RAW damage has Restart errors, Row errors, Bit flips, Stuck bit and Calibration; all five at zero bypass the effect. RAW damage starts Normal in Random; choose Off to preserve manual values. Reset restores RAW damage to Normal and Pixelate to Off. Forgotten Game adds Ember 32 pixels and wide CRT rows, with Line size in Custom → CRT; Soft Tape has stronger colour trails and glow with a short afterglow. Drag the Presets header up to expand or down to collapse and close; the list starts expanded in landscape. The top camera lock controls Keep Screen On. Video is currently silent; Pixelate and Phosphor can slow the live preview. See [downloads, device-check status and current availability](https://gleitzsch.com/#availability).

[Visit the Gleitzsch website](https://gleitzsch.com/).

Updates: [Telegram (in Russian)](https://t.me/gleitzsch).

This repository hosts the website and collects [issues and feedback](https://github.com/kirilenkobm/gleitzsch-site/issues). For private support, privacy or commercial licensing questions, [email me](mailto:gleitzsch@mail.online-impressum.de).

Thanks to **Codex** for helping me express what I feel in code, and to **Cursor** for helping along the way.

---

© 2026 Bogdan Kirilenko. Made with 🔮 in Berlin.

[Terms of Use](https://gleitzsch.com/terms) · [Impressum](https://mein.online-impressum.de/gleitzsch/).
