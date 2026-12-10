/* =====================================================
   EVENT COLORS (multi-event step 4)
   Shared per-event color resolution for calendar,
   task list and the create-event form.
===================================================== */
(function (global) {
    "use strict";

    const PALETTE = [
        "#e11d48", "#f59e0b", "#10b981", "#3b82f6", "#8b5cf6",
        "#ec4899", "#14b8a6", "#f97316", "#6366f1", "#84cc16"
    ];

    function isValidColor(value) {
        return /^#[0-9a-f]{6}$/i.test(String(value || "").trim());
    }

    function hashCode(text) {
        let hash = 0;
        const value = String(text || "");
        for (let i = 0; i < value.length; i++) {
            hash = ((hash << 5) - hash + value.charCodeAt(i)) | 0;
        }
        return Math.abs(hash);
    }

    // event: { event_id, color } or a bare event_id string.
    function colorFor(event) {
        const stored = typeof event === "object" && event ? event.color : null;
        if (isValidColor(stored)) return String(stored).toLowerCase();
        const id = typeof event === "object" && event ? event.event_id : event;
        return PALETTE[hashCode(id) % PALETTE.length];
    }

    // First palette color not already used by existing events.
    function suggest(usedColors) {
        const used = new Set((usedColors || [])
            .filter(isValidColor)
            .map(c => String(c).toLowerCase()));
        const free = PALETTE.find(c => !used.has(c));
        return free || PALETTE[used.size % PALETTE.length];
    }

    const api = { PALETTE, isValidColor, colorFor, suggest };
    if (typeof module !== "undefined" && module.exports) {
        module.exports = api;
    }
    global.EventColors = api;
})(typeof window !== "undefined" ? window : globalThis);
