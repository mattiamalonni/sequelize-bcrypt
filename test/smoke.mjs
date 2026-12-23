// Runs on the oldest supported version of Node.js, where the development tools do not work
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

import { DataTypes, Sequelize } from 'sequelize';

import * as esm from '../dist/index.js';

const cjs = createRequire(import.meta.url)('../dist/index.cjs');

assert.deepEqual(new Set(Object.keys(cjs)), new Set(Object.keys(esm)));
for (const { useBcrypt } of [esm, cjs]) {
  const sequelize = new Sequelize({ dialect: 'sqlite', storage: ':memory:', logging: false });
  const User = useBcrypt(sequelize.define('User', { password: DataTypes.STRING }), { rounds: 4 });
  await sequelize.sync();
  await User.bulkCreate([{ password: 'first' }]);
  assert.equal((await User.findOne()).authenticate('first'), true);
  await User.update({ password: 'second' }, { where: {} });
  assert.equal(await (await User.findOne()).authenticateAsync('second'), true);
  await assert.rejects(User.create({ password: 'x'.repeat(73) }), /72 bytes/);
  await sequelize.close();
}
console.log(`OK on Node.js ${process.version}`);
