/**
 * Run with: npm test (from manager/).
 *
 * scripts/vendor-doberge.sh, which makes the two tarballs under vendor/. The
 * image installs what SHA256SUMS names there, so one build has to take the
 * place of the last one, also of one from before the library changed its name.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');

const SCRIPT = 'vendor-doberge.sh';
const ENGINES = '>=1.2.0 <1.3.0';
// Packs two files that say when they were built, by the names npm gives them.
const PACK = `const fs = require('fs');
fs.mkdirSync(process.argv[2]);
for (const name of ['doberge', 'doberge-beignet']) fs.writeFileSync(process.argv[2] + '/' + name + '-1.2.3.tgz', name + process.env.SOURCE_DATE_EPOCH);`;

test('one build takes the place of the last, whichever name it had, and can be made again', (t) => {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vendor-'));
	t.after(() => fs.rmSync(root, { recursive: true, force: true }));
	const write = (file, text) => {
		fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
		fs.writeFileSync(path.join(root, file), text);
	};
	const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', npm_config_update_notifier: 'false' };
	const git = (...args) => execFileSync('git', ['-C', path.join(root, 'library'), '-c', 'user.name=x', '-c', 'user.email=x@localhost', ...args], { env, encoding: 'utf8' }).trim();
	write('library/package.json', JSON.stringify({ name: 'doberge', version: '1.2.3', scripts: { 'pack:release': 'node pack.js' } }));
	write('library/packages/beignet/package.json', JSON.stringify({ name: '@doberge/beignet', version: '1.2.3', peerDependencies: { beignet: ENGINES } }));
	write('library/pack.js', PACK);
	git('init', '--quiet');
	git('add', '.');
	git('commit', '--quiet', '-m', 'x');
	const commit = git('rev-parse', 'HEAD');

	const vendor = path.join(root, 'app', 'vendor');
	const kept = ['.gitkeep', 'beignet-local.tgz'];
	const last = ['ts-tap-0.0.1-gaaaaaaaaaaaa.tgz', 'ts-tap-beignet-0.0.1-gaaaaaaaaaaaa.tgz', 'ts-tap.lock.json',
		'doberge-0.1.0-gbbbbbbbbbbbb.tgz', 'doberge-beignet-0.1.0-gbbbbbbbbbbbb.tgz', 'doberge.lock.json', 'SHA256SUMS'];
	for (const name of [...kept, ...last]) write(`app/vendor/${name}`, 'x');
	write(`app/scripts/${SCRIPT}`, fs.readFileSync(path.join(__dirname, '..', '..', 'scripts', SCRIPT), 'utf8'));
	const run = (...args) => {
		const { status, stdout, stderr } = spawnSync('bash', [path.join(root, 'app', 'scripts', SCRIPT), ...args, path.join(root, 'library')], { env, encoding: 'utf8' });
		return { status, said: stdout + stderr };
	};

	const made = run();
	assert.equal(made.status, 0, made.said);
	const files = ['doberge', 'doberge-beignet'].map((name) => `${name}-1.2.3-g${commit.slice(0, 12)}.tgz`);
	assert.deepEqual(fs.readdirSync(vendor).sort(), [...kept, 'SHA256SUMS', ...files, 'doberge.lock.json'].sort());
	const lock = JSON.parse(fs.readFileSync(path.join(vendor, 'doberge.lock.json'), 'utf8'));
	assert.deepEqual([lock.commit, lock.engine], [commit, ENGINES]);
	assert.deepEqual(lock.packages.map(({ name, file }) => [name, file]), [['doberge', files[0]], ['@doberge/beignet', files[1]]]);

	const again = run('--verify');
	assert.equal(again.status, 0, again.said);
	write(`app/vendor/${files[0]}`, 'another');
	assert.notEqual(run('--verify').status, 0, 'a tarball that is not the one of the commit');
});
