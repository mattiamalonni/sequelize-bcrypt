# Changelog

## 3.0.0

### Passwords saved without a hash

Up to version 2.0.0, `bulkCreate`, `Model.update` and `upsert` saved passwords **as plain text**. Now they hash them. If you use one of these methods, look for the passwords already in your database, which do not start with `$2`:

```ts
import { Op } from 'sequelize';

const users = await User.unscoped().findAll({
  where: { password: { [Op.not]: null, [Op.notLike]: '$2%' } },
});

for (const user of users) {
  user.changed('password', true);
  await user.save({ validate: false });
}
```

Consider asking these users for a new password, because the old one may also be in your logs and backups.

### Changed

- **Breaking:** if you already hashed the passwords given to `bulkCreate`, `Model.update` or `upsert`, stop doing it or add `hooks: false`. Otherwise they are hashed twice.
- **Breaking:** passwords longer than 72 bytes are rejected, because bcrypt ignores the rest. `truncate: true` restores the previous behavior. Those already saved keep working.
- `useBcrypt` returns the model, with the types of the comparison methods.
- It works with Node.js 18 or later, instead of 24.

### Added

- `authenticateAsync`, which does not block Node.js.
- `rehash`, which updates the hashes with a lower cost when users log in.
- `bcrypt`, to use the native implementation.

### Fixed

- Saving an instance again after the database refused it hashed the hash, and the password no longer worked.
- Validators such as `len` ran on the hash, and refused valid passwords in an update.
- Attributes with their own `get` or `set` did not work.

## 2.0.0

- Rewritten in TypeScript, for ES modules and CommonJS.
