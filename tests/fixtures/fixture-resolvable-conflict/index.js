// Minimal entry point for the resolvable-conflict fixture.
// This file intentionally uses lodash to give the AI repair agent
// something real to patch when the forced override changes the API surface.
const _ = require('lodash');

// lodash@3 uses _.pluck; lodash@4 replaced it with _.map
// This will fail at runtime under lodash@4 after the resolver forces the upgrade.
const items = [{ name: 'alpha' }, { name: 'beta' }];
const names = _.pluck ? _.pluck(items, 'name') : _.map(items, 'name');
console.log('Fixture result:', names);
