'use strict';

/** Taken from chicory-umbrel, server/atomic-save.js, at f94a9e2. */
const fs = require('node:fs');
const path = require('node:path');

function atomicSave(file, value) {
	atomicWrite(file, JSON.stringify(value));
}

/** The whole text or none of it, on the disk when this returns, and for its owner only. */
function atomicWrite(file, text) {
	fs.mkdirSync(path.dirname(file), { recursive: true });
	const temporary = `${file}.tmp`;
	const fd = fs.openSync(temporary, 'w', 0o600);
	try { fs.writeFileSync(fd, text); fs.fsyncSync(fd); }
	finally { fs.closeSync(fd); }
	fs.renameSync(temporary, file);
	syncFolder(path.dirname(file));
}

function syncFolder(folder) {
	const directory = fs.openSync(folder, 'r');
	try { fs.fsyncSync(directory); } finally { fs.closeSync(directory); }
}

module.exports = { atomicSave, atomicWrite, syncFolder };
