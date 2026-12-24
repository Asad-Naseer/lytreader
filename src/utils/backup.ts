const ENCODE_CHUNK_SIZE = 24576; // 8192 * 3: avoids mid-stream '=' padding and call-stack limits
const DECODE_CHUNK_SIZE = 32768; // 8192 * 4: preserves base64 4-character group alignment

// Helper to convert ArrayBuffer to Base64 string for JSON storage
export const bufferToBase64 = (buf: ArrayBuffer): string => {
    const bytes = new Uint8Array(buf);
    if (bytes.byteLength === 0) return '';

    const chunks: string[] = [];
    for (let i = 0; i < bytes.byteLength; i += ENCODE_CHUNK_SIZE) {
        const end = Math.min(i + ENCODE_CHUNK_SIZE, bytes.byteLength);
        chunks.push(window.btoa(String.fromCharCode(...bytes.subarray(i, end))));
    }
    return chunks.join('');
};

// Helper to convert Base64 string back to ArrayBuffer
export const base64ToBuffer = (base64: string): ArrayBuffer => {
    const clean = /\s/.test(base64) ? base64.replace(/\s+/g, '') : base64;
    const len = clean.length;
    if (len === 0) return new ArrayBuffer(0);

    const fullGroups = Math.floor(len / 4);
    const rem = len % 4;
    let byteLength: number;
    if (rem === 0) {
        const padding = clean.endsWith('==') ? 2 : clean.endsWith('=') ? 1 : 0;
        byteLength = fullGroups * 3 - padding;
    } else if (rem === 2) {
        byteLength = fullGroups * 3 + 1;
    } else if (rem === 3) {
        byteLength = fullGroups * 3 + 2;
    } else {
        // Delegate invalid length to window.atob for the standard error
        window.atob(clean);
        return new ArrayBuffer(0);
    }

    const bytes = new Uint8Array(byteLength);
    let writeOffset = 0;
    for (let i = 0; i < len; i += DECODE_CHUNK_SIZE) {
        const binary = window.atob(clean.slice(i, i + DECODE_CHUNK_SIZE));
        for (let j = 0; j < binary.length; j++) {
            bytes[writeOffset++] = binary.charCodeAt(j);
        }
    }
    return bytes.buffer;
};