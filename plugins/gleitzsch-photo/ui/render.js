// The module is bundled with the plugin. No photo passes through the local HTTP server.
importScripts('/still.js');

self.onmessage = ({ data }) => {
    const { width, height, fullWidth, fullHeight, settings, pixels } = data;
    try {
        const limit = GleitzschStill.blockedPass(fullWidth, fullHeight, settings);
        const result = GleitzschStill.render(pixels, width, height, settings);
        self.postMessage({ result, limit: limit?.pixels }, [result.buffer]);
    } catch {
        self.postMessage({ error: true });
    }
};
