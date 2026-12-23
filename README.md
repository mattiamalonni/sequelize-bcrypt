# sequelize-bcrypt

[![npm](https://img.shields.io/npm/v/sequelize-bcrypt)](https://www.npmjs.com/package/sequelize-bcrypt)
[![CI](https://github.com/mattiamalonni/sequelize-bcrypt/actions/workflows/ci.yml/badge.svg)](https://github.com/mattiamalonni/sequelize-bcrypt/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/npm/l/sequelize-bcrypt)](LICENSE)

Hashes the passwords of your [Sequelize](https://sequelize.org) models with bcrypt, whichever way you save them, and compares them.

```ts
import { DataTypes, Sequelize } from 'sequelize';
import { useBcrypt } from 'sequelize-bcrypt';

const sequelize = new Sequelize('sqlite::memory:');

const User = useBcrypt(
  sequelize.define('User', {
    email: DataTypes.STRING,
    password: DataTypes.STRING,
  }),
);

const user = await User.create({ email: 'ada@example.com', password: 'correct horse' });

await user.authenticateAsync('correct horse'); // true
await user.authenticateAsync('wrong'); // false
```

## Installation

```sh
npm install sequelize-bcrypt
```

It needs Sequelize 6 and Node.js 18 or later. It works with both `import` and `require`.

## What is hashed

| Method                                      | Hashed                       |
| ------------------------------------------- | ---------------------------- |
| `create`, `save`, `update`, `findOrCreate`  | ✅                           |
| `bulkCreate`, also with `updateOnDuplicate` | ✅                           |
| `Model.update`                              | ✅                           |
| `upsert`                                    | ✅                           |
| `upsert` with `validate: false`             | It throws, and saves nothing |
| Anything with `hooks: false`, and raw SQL   | ❌ Saved as it is            |

- `null` and `undefined` stay as they are.
- A password is hashed once, even if the database refuses it and you save the instance again.
- Validators such as `len` check the password, and never the hash.

Do you already have a hash, for example in a seed? Save it with `hooks: false`, or it will be hashed again:

```ts
await User.bulkCreate([{ email, password: hash }], { hooks: false });
```

## Options

```ts
useBcrypt(User, { field: 'pin', compare: 'checkPin', rounds: 13 });

await user.checkPinAsync('1234');
```

| Option     | Default          | Description                                                                     |
| ---------- | ---------------- | ------------------------------------------------------------------------------- |
| `field`    | `'password'`     | The attribute to hash. Call `useBcrypt` again for each other attribute.         |
| `compare`  | `'authenticate'` | The name of the comparison method. The asynchronous one has the `Async` suffix. |
| `rounds`   | `12`             | The cost, from 4 to 31. Each one more doubles the time.                         |
| `rehash`   | `false`          | Updates the hashes with a lower cost. [See below](#increasing-the-cost).        |
| `truncate` | `false`          | Accepts passwords longer than 72 bytes. [See below](#long-passwords).           |
| `bcrypt`   | `bcryptjs`       | The functions to use. [See below](#native-bcrypt).                              |

## Comparing

Prefer `authenticateAsync` in a server. `authenticate` returns the result directly, but nothing else can run until it ends, which takes about a quarter of a second with 12 rounds.

Both return `false` if the password was not loaded, for example because a scope excludes it.

## Increasing the cost

Computers get faster, so a good cost today is a low one in a few years. With `rehash`, `authenticateAsync` saves a new hash when the password is right and its hash has a cost lower than `rounds`. Users do not notice, and `updatedAt` does not change.

```ts
useBcrypt(User, { rounds: 14, rehash: true });

await user.authenticateAsync(password); // pass { transaction } to use one
```

## Long passwords

bcrypt reads only the first 72 bytes, so two longer passwords that start in the same way are the same one. For this reason they are rejected with a `ValidationError`. With `truncate: true` they are accepted, and the rest is ignored.

## Native bcrypt

[`bcryptjs`](https://github.com/dcodeIO/bcrypt.js) is written in JavaScript and works everywhere. [`bcrypt`](https://github.com/kelektiv/node.bcrypt.js) is faster and does not use the main thread. Their hashes are compatible, so you can change at any time:

```ts
import bcrypt from 'bcrypt';

useBcrypt(User, { bcrypt });
```

## TypeScript

`useBcrypt` returns the same model, with the types of the new methods. Classes can declare them:

```ts
import type { BcryptCompareAsyncMethod, BcryptCompareMethod } from 'sequelize-bcrypt';

class User extends Model<InferAttributes<User>, InferCreationAttributes<User>> {
  declare password: string;
  declare authenticate: BcryptCompareMethod;
  declare authenticateAsync: BcryptCompareAsyncMethod;
}

User.init({ password: DataTypes.STRING }, { sequelize });
useBcrypt(User);
```

## Errors

- `ValidationError`, from Sequelize: the password is longer than 72 bytes.
- `BcryptError`: bcrypt failed, and `cause` is its error, or the password cannot be hashed in an `upsert` with `validate: false`.
- `TypeError`, `RangeError` and `Error`: the options are wrong, or the password is not a string.

## Upgrading

See the [changelog](CHANGELOG.md). Version 3 fixes passwords saved without a hash: [check your database](CHANGELOG.md#passwords-saved-without-a-hash) if you use `bulkCreate`, `Model.update` or `upsert`.

## Development

```sh
npm install
npm run check # formatting, lint, types and tests
npm run build
```

Publishing a GitHub release whose tag is the version in `package.json` publishes the package to npm.

## License

[MIT](LICENSE)
