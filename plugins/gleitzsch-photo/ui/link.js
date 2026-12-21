globalThis.gleitzschLink = (() => {
    const token = location.hash.slice(1);
    history.replaceState(null, '', '/');
    let revision = -1;
    let onState;
    let onConnection;
    let connected;

    function report(value) {
        if (connected === value) return;
        connected = value;
        onConnection(value);
    }

    async function request(index, expected) {
        const headers = { Authorization: 'Bearer ' + token, 'X-Revision': String(Math.max(0, expected)) };
        if (expected < 0) headers['X-Initial'] = '1';
        if (index) headers['X-Index'] = String(index);
        const reply = await fetch(index ? '/select' : '/state', {
            method: index ? 'POST' : 'GET', headers, credentials: 'omit', redirect: 'error',
            signal: AbortSignal.timeout(25000),
        });
        if (!reply.ok && reply.status !== 409) throw new Error('Редактор отключён');
        if (reply.status !== 204) {
            const state = await reply.json();
            if (state.revision > revision) {
                revision = state.revision;
                onState(state);
            }
        }
        report(true);
    }

    async function start(stateHandler, connectionHandler) {
        onState = stateHandler;
        onConnection = connectionHandler;
        if (!/^[a-zA-Z0-9_-]{43}$/.test(token)) return report(false);
        let failures = 0;
        while (failures < 5) {
            try {
                await request(null, revision);
                failures = 0;
            } catch {
                report(false);
                failures++;
                await new Promise(resolve => setTimeout(resolve, 1000 * failures));
            }
        }
    }

    let queuedSelection;
    let selecting = false;
    async function select(index, expected) {
        queuedSelection = index;
        if (selecting) return;
        selecting = true;
        try {
            while (queuedSelection !== undefined) {
                const next = queuedSelection;
                queuedSelection = undefined;
                await request(next, expected);
                expected = revision;
            }
        } catch (error) {
            report(false);
            throw error;
        } finally {
            selecting = false;
        }
    }

    return Object.freeze({ start, select });
})();
