// Copies the Pushee Swift SDK (sdks/swift) into ios/Vendor, where Package.swift builds it as
// local targets: Swift Package Manager cannot depend on a package in a subfolder of a git
// repository. Runs on `npm pack` / `npm publish` (prepack) and before `npm run verify:ios`.
// Installed from npm, the package already contains ios/Vendor and this script does nothing.
import { cpSync, existsSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const source = join(root, '..', 'swift', 'Sources');
const target = join(root, 'ios', 'Vendor');
const modules = ['Pushee', 'PusheeCore', 'PusheeLiveActivities', 'PusheeNotificationService'];

if (!existsSync(source)) {
  if (modules.every((m) => existsSync(join(target, m)))) process.exit(0);
  console.error(`The Pushee Swift SDK was not found at ${source} and ios/Vendor is incomplete.`);
  process.exit(1);
}

rmSync(target, { recursive: true, force: true });
for (const module of modules) {
  cpSync(join(source, module), join(target, module), { recursive: true });
}
console.log(`Copied ${modules.join(', ')} from sdks/swift to ios/Vendor.`);
