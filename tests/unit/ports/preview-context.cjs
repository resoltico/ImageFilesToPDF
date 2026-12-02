"use strict";
function previewContext(count, folders = [], extra = {}) {
    return {
        count, selectedFolders: 0, rejected: [], duplicates: [], skipped: [],
        previews: {
            combined: { documents: count > 0 ? 1 : 0, pages: count, folders: folders.slice(0, 1) },
            separate: { documents: count, pages: count, folders }
        },
        ...extra
    };
}
module.exports = { previewContext };
