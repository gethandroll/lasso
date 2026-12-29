import assert from 'node:assert/strict';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { experimental_readRawConfig as readRawConfig } from 'wrangler';
import { CONFIG, PRIVATE, PUBLIC } from './config.mjs';

/** A configuration without what is its owner's: the account, the address, and the value of each variable, whose names stay. */
function shared(path) {
  const { $schema: _schema, account_id: _account, routes, vars, main, assets, ...rest } = readRawConfig({ config: path }).rawConfig;
  const from = (file) => join(dirname(path), file);
  return {
    ...rest,
    main: from(main),
    assets: { ...assets, directory: from(assets.directory) },
    routes: routes.map(({ pattern: _pattern, ...route }) => route),
    vars: Object.keys(vars).sort(),
  };
}

test('the two configurations differ in what is the owner’s and in nothing else', { skip: CONFIG === PUBLIC && 'there is one' }, () => {
  assert.deepEqual(shared(PRIVATE), shared(PUBLIC));
});

test('the class and the migration that hold the store are as they always were', () => {
  const { migrations, durable_objects } = shared(CONFIG);
  assert.deepEqual(migrations, [{ tag: 'v1', new_sqlite_classes: ['Lasso'] }]);
  assert.deepEqual(durable_objects, { bindings: [{ name: 'LASSO', class_name: 'Lasso' }] });
});
