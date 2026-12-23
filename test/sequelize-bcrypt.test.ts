import { AsyncLocalStorage } from 'node:async_hooks';

import bcrypt from 'bcrypt';
import bcryptjs, { compare, hash } from 'bcryptjs';
import {
  AggregateError,
  DataTypes,
  Model,
  Sequelize,
  ValidationError,
  type CreationOptional,
  type InferAttributes,
  type InferCreationAttributes,
} from 'sequelize';
import { afterEach, beforeEach, describe, expect, expectTypeOf, it, vi } from 'vitest';

import useBcrypt, {
  BcryptError,
  type BcryptCompareAsyncMethod,
  type BcryptCompareMethod,
  type BcryptOptions,
} from '../src/index.ts';

const rounds = 4;
const HASH = /^\$2[aby]\$04\$/;

let sequelize: Sequelize;

async function createUser(options: BcryptOptions<'authenticate'> = {}, validate = {}) {
  const User = useBcrypt(
    sequelize.define('User', {
      email: { type: DataTypes.STRING, unique: true },
      password: { type: DataTypes.STRING, field: 'password_hash', validate },
      recoveryPassword: DataTypes.STRING,
    }),
    { rounds, ...options },
  );
  await sequelize.sync();
  const readHashes = async () =>
    (await User.findAll({ order: ['id'] })).map((user) => user.get('password') as string);
  return { User, readHashes };
}

beforeEach(() => {
  sequelize = new Sequelize({ dialect: 'sqlite', storage: ':memory:', logging: false });
});

afterEach(async () => {
  vi.restoreAllMocks();
  await sequelize.close();
});

describe('every way of saving', () => {
  it('create and save', async () => {
    const { User } = await createUser();
    const user = await User.create({ email: 'a', password: 'first' });
    const first = user.get('password');
    expect(first).toMatch(HASH);
    expect(user.authenticate('first')).toBe(true);
    expect(user.authenticate('other')).toBe(false);

    await user.save();
    await user.update({ email: 'b' });
    expect(user.get('password')).toBe(first);

    await user.update({ password: 'second' });
    await user.reload();
    expect(user.authenticate('second')).toBe(true);
    expect(user.authenticate('first')).toBe(false);
  });

  it('findOrCreate', async () => {
    const { User } = await createUser();
    const [user] = await User.findOrCreate({ where: { email: 'a' }, defaults: { password: 'x' } });
    expect(user.authenticate('x')).toBe(true);
  });

  it.each([
    {},
    { validate: true },
    { individualHooks: true },
    { individualHooks: true, validate: true },
  ])('bulkCreate with %j', async (options) => {
    const { User } = await createUser({}, { len: [3, 20] });
    const created = await User.bulkCreate(
      [{ email: 'a', password: 'first' }, { email: 'b', password: 'second' }, { email: 'c' }],
      options,
    );
    expect(created[0]!.authenticate('first')).toBe(true);
    const users = await User.findAll({ order: ['email'] });
    expect(users[0]!.authenticate('first')).toBe(true);
    expect(users[1]!.authenticate('second')).toBe(true);
    expect(users[2]!.get('password')).toBeNull();
  });

  it('bulkCreate with updateOnDuplicate', async () => {
    const { User } = await createUser();
    const { id } = (await User.create({ email: 'a', password: 'first' })).get() as { id: number };
    await User.bulkCreate([{ id, email: 'a', password: 'second' }], {
      updateOnDuplicate: ['password'],
    });
    expect((await User.findByPk(id))!.authenticate('second')).toBe(true);
  });

  it.each([{}, { individualHooks: true }])('Model.update with %j', async (options) => {
    const { User } = await createUser({}, { len: [3, 20] });
    await User.bulkCreate([
      { email: 'a', password: 'first' },
      { email: 'b', password: 'second' },
    ]);
    const values = Object.freeze({ password: 'third' });
    await User.update(values, { where: {}, ...options });
    const users = await User.findAll();
    expect(users.map((user) => user.authenticate('third'))).toEqual([true, true]);

    await User.update({ recoveryPassword: 'x' }, { where: {}, ...options });
    await User.update({ password: null }, { where: { email: 'b' }, ...options });
    const [a, b] = await User.findAll({ order: ['id'] });
    expect(a!.authenticate('third')).toBe(true);
    expect(b!.get('password')).toBeNull();
  });

  it('upsert', async () => {
    const { User } = await createUser({}, { len: [3, 20] });
    await User.upsert({ email: 'a', password: 'first' });
    await User.upsert({ email: 'a', password: 'second' });
    const users = await User.findAll();
    expect(users).toHaveLength(1);
    expect(users[0]!.authenticate('second')).toBe(true);
    await expect(User.upsert({ email: 'a', password: 'x' })).rejects.toThrow(ValidationError);
  });

  it('upsert without validation is refused instead of saving the password', async () => {
    const { User, readHashes } = await createUser();
    await expect(
      User.upsert({ email: 'a', password: 'first' }, { validate: false }),
    ).rejects.toThrow(BcryptError);
    expect(await readHashes()).toEqual([]);
    await User.upsert({ email: 'a' }, { validate: false });
    expect(await readHashes()).toEqual([null]);
  });

  it('an associated model', async () => {
    const { User } = await createUser();
    const Team = sequelize.define('Team', { name: DataTypes.STRING });
    Team.hasMany(User);
    await sequelize.sync({ force: true });
    const include = [User];
    await Team.create({ name: 'a', Users: [{ password: 'first' }] }, { include });
    await Team.bulkCreate([{ name: 'b', Users: [{ password: 'second' }] }], { include });
    const users = await User.findAll({ order: ['id'] });
    expect(users[0]!.authenticate('first')).toBe(true);
    expect(users[1]!.authenticate('second')).toBe(true);
  });
});

describe('models', () => {
  it('with a getter that hides the hash and a setter', async () => {
    const User = useBcrypt(
      sequelize.define('User', {
        password: {
          type: DataTypes.STRING,
          get: () => undefined,
          set(value: string) {
            this.setDataValue('password', value.trim());
          },
        },
      }),
      { rounds },
    );
    await sequelize.sync();
    const user = await User.create({ password: ' first ' });
    await User.bulkCreate([{ password: ' first ' }], { validate: true });
    await User.upsert({ id: 3, password: ' first ' });
    const users = await User.findAll();
    expect(users.map((item) => item.authenticate('first'))).toEqual([true, true, true]);
    await user.update({ password: ' second ' });
    expect(user.authenticate('second')).toBe(true);
    expect(user.get('password')).toBeUndefined();
  });

  it('with scopes', async () => {
    const User = useBcrypt(
      sequelize.define(
        'User',
        { password: DataTypes.STRING },
        {
          defaultScope: { attributes: { exclude: ['password'] } },
          scopes: { login: { attributes: { include: ['password'] } } },
        },
      ),
      { rounds, rehash: true },
    );
    await sequelize.sync();
    const Login = User.scope('login') as typeof User;
    await Login.bulkCreate([{ password: 'first' }]);
    expect((await User.findOne())!.authenticate('first')).toBe(false);
    expect(await (await Login.findOne())!.authenticateAsync('first')).toBe(true);
    await Login.update({ password: 'second' }, { where: {} });
    expect((await Login.findOne())!.authenticate('second')).toBe(true);
  });
});

describe('hashing once', () => {
  it('keeps the password when the database refuses the first attempt', async () => {
    const { User } = await createUser({}, { len: [3, 20] });
    await User.create({ email: 'a', password: 'first' });
    const user = User.build({ email: 'a', password: 'second' });
    await expect(user.save()).rejects.toThrow();
    user.set('email', 'b');
    await user.save();
    await user.reload();
    expect(user.authenticate('second')).toBe(true);
  });

  it('keeps the password when it is not one of the saved fields', async () => {
    const { User } = await createUser();
    const user = await User.create({ email: 'a', password: 'first' });
    user.set({ email: 'b', password: 'second' });
    await user.save({ fields: ['email'] });
    expect((await User.findOne())!.authenticate('first')).toBe(true);
    await user.save();
    expect((await User.findOne())!.authenticate('second')).toBe(true);
  });
});

describe('validation', () => {
  it('is about the password and not about the hash', async () => {
    const { User, readHashes } = await createUser({}, { len: [5, 20] });
    const user = await User.create({ email: 'a', password: 'first' });
    await user.update({ password: 'second' });
    await user.validate();
    expect(user.authenticate('second')).toBe(true);

    await expect(user.update({ password: 'x' })).rejects.toThrow(ValidationError);
    await expect(User.update({ password: 'x' }, { where: {} })).rejects.toThrow(ValidationError);
    await expect(
      User.bulkCreate([{ password: 'first' }, { password: 'x' }], { validate: true }),
    ).rejects.toThrow(AggregateError);
    expect(await readHashes()).toHaveLength(1);
  });

  it('rejects what bcrypt would cut', async () => {
    const { User, readHashes } = await createUser();
    const long = 'è'.repeat(37);
    const error = await User.create({ password: long }).catch((reason: unknown) => reason);
    expect(error).toBeInstanceOf(ValidationError);
    expect((error as ValidationError).errors).toMatchObject([{ path: 'password' }]);
    expect(JSON.stringify(error)).not.toContain('èèè');
    await expect(User.bulkCreate([{ password: long }])).rejects.toThrow('72 bytes');
    await expect(User.upsert({ password: long })).rejects.toThrow('72 bytes');
    expect(await readHashes()).toEqual([]);

    await User.create({ password: 'è'.repeat(36) });
    await expect(User.update({ password: long }, { where: {} })).rejects.toThrow('72 bytes');
  });

  it('can accept long passwords', async () => {
    const { User } = await createUser({ truncate: true });
    const user = await User.create({ password: 'a'.repeat(100) });
    expect(user.authenticate('a'.repeat(100))).toBe(true);
  });

  it('rejects other types', async () => {
    const { User } = await createUser();
    const user = await User.create({ password: 'first' });
    user.set('password', 123);
    await expect(user.save()).rejects.toThrow('must contain a string');
    const values = { password: sequelize.literal("'x'") };
    await expect(User.update(values, { where: {} })).rejects.toThrow('must contain a string');
  });
});

describe('comparison', () => {
  it('has an asynchronous version', async () => {
    const { User } = await createUser();
    const user = await User.create({ password: 'first' });
    expect(await user.authenticateAsync('first')).toBe(true);
    expect(await user.authenticateAsync('other')).toBe(false);
  });

  it('is false without a hash or a password', async () => {
    const { User } = await createUser();
    const user = await User.create({ email: 'a' });
    expect(user.get('password')).toBeUndefined();
    expect(user.authenticate('x')).toBe(false);
    expect(await user.authenticateAsync('x')).toBe(false);
    await user.update({ password: 'first' });
    expect(user.authenticate(null as never)).toBe(false);
    expect(await user.authenticateAsync(undefined as never)).toBe(false);
  });

  it('cannot be seen in the values of the instance', async () => {
    const { User } = await createUser();
    const user = await User.create({ password: 'first' });
    expect(Object.keys(user)).not.toContain('authenticate');
    expect(JSON.stringify(user)).not.toContain('authenticate');
  });
});

const cost = (value: unknown) => String(value).slice(4, 6);

describe('rehash', () => {
  it('updates the hashes with a lower cost', async () => {
    const { User, readHashes } = await createUser({ rounds: 5, rehash: true });
    const old = await hash('first', 4);
    await User.bulkCreate([{ password: old }], { hooks: false });
    const user = (await User.findOne())!;
    const { updatedAt } = user.get() as { updatedAt: Date };

    expect(await user.authenticateAsync('other')).toBe(false);
    expect(await readHashes()).toEqual([old]);
    expect(await user.authenticateAsync('first')).toBe(true);
    expect(cost((await readHashes())[0])).toBe('05');
    expect(user.changed()).toBe(false);
    expect(user.get('password')).toBe((await readHashes())[0]);
    expect(user.authenticate('first')).toBe(true);
    await user.reload();
    expect((user.get() as { updatedAt: Date }).updatedAt).toEqual(updatedAt);

    const update = vi.spyOn(User, 'update');
    expect(await user.authenticateAsync('first')).toBe(true);
    expect(update).not.toHaveBeenCalled();
  });

  it('never replaces a password that changed in the meantime', async () => {
    const { User } = await createUser({ rounds: 5, rehash: true });
    await User.bulkCreate([{ password: await hash('first', 4) }], { hooks: false });
    const [stale, current] = [(await User.findOne())!, (await User.findOne())!];
    await current.update({ password: 'second' });
    expect(await stale.authenticateAsync('first')).toBe(true);
    await current.reload();
    expect(current.authenticate('second')).toBe(true);
  });

  it('follows the transaction', async () => {
    const { User, readHashes } = await createUser({ rounds: 5, rehash: true });
    const old = await hash('first', 4);
    await User.bulkCreate([{ password: old }], { hooks: false });
    const transaction = await sequelize.transaction();
    const user = (await User.findOne({ transaction }))!;
    await user.authenticateAsync('first', { transaction });
    await transaction.rollback();
    expect(await readHashes()).toEqual([old]);
  });

  it('follows the automatic transaction and ignores the scopes', async () => {
    const store = new AsyncLocalStorage<Map<string, unknown>>();
    // What Sequelize needs from the package `cls-hooked`
    const namespace = {
      bind: (callback: unknown) => callback,
      run: (callback: (context: unknown) => unknown) => store.run(new Map(), () => callback({})),
      get: (key: string) => store.getStore()?.get(key),
      set: (key: string, value: unknown) => store.getStore()?.set(key, value),
    };
    const Scoped = class extends Sequelize {};
    Object.defineProperty(Scoped, '_cls', { value: namespace });
    const database = new Scoped({ dialect: 'sqlite', storage: ':memory:', logging: false });
    const User = useBcrypt(
      database.define(
        'User',
        { password: DataTypes.STRING },
        { defaultScope: { where: { id: 0 } } },
      ),
      { rounds: 5, rehash: true },
    );
    await database.sync();
    const old = await hash('first', 4);
    await User.bulkCreate([{ password: old }], { hooks: false });
    const find = async () => (await User.unscoped().findOne())!;

    const rollback = new Error('rollback');
    await expect(
      database.transaction(async () => {
        expect(await ((await find()) as InstanceType<typeof User>).authenticateAsync('first')).toBe(
          true,
        );
        expect(cost((await find()).get('password'))).toBe('05');
        throw rollback;
      }),
    ).rejects.toBe(rollback);
    expect((await find()).get('password')).toBe(old);
    await database.close();
  });

  it('is off by default', async () => {
    const { User, readHashes } = await createUser({ rounds: 5 });
    const old = await hash('first', 4);
    await User.bulkCreate([{ password: old }], { hooks: false });
    expect(await (await User.findOne())!.authenticateAsync('first')).toBe(true);
    expect(await readHashes()).toEqual([old]);
  });
});

describe('implementation', () => {
  it('can be the native one', async () => {
    const spy = vi.spyOn(bcrypt, 'hash');
    const { User } = await createUser({ bcrypt });
    const user = await User.create({ password: 'first' });
    expect(spy).toHaveBeenCalledTimes(1);
    expect(user.authenticate('first')).toBe(true);
    expect(await user.authenticateAsync('first')).toBe(true);
    expect(await compare('first', user.get('password') as string)).toBe(true);
  });

  it('wraps its errors', async () => {
    const cause = new Error('hash failed');
    vi.spyOn(bcryptjs, 'hash').mockRejectedValueOnce(cause);
    const { User } = await createUser();
    const error = await User.create({ password: 'first' }).catch((reason: unknown) => reason);
    expect(error).toBeInstanceOf(BcryptError);
    expect(error).toMatchObject({ message: 'Failed to hash password', cause });
  });
});

describe('configuration', () => {
  it('supports several fields and methods', async () => {
    const { User } = await createUser();
    const Aliased = useBcrypt(User, { rounds, compare: 'verify' });
    useBcrypt(User, { rounds });
    const Both = useBcrypt(Aliased, {
      field: 'recoveryPassword',
      compare: 'verifyRecovery',
      rounds,
    });
    expect(Both).toBe(User);

    const [user] = await Both.bulkCreate([{ password: 'main', recoveryPassword: 'recovery' }], {
      validate: true,
    });
    expect(user!.authenticate('main')).toBe(true);
    expect(user!.verify('main')).toBe(true);
    expect(await user!.verifyRecoveryAsync('recovery')).toBe(true);
    expect(user!.verifyRecovery('main')).toBe(false);
    await user!.update({ recoveryPassword: 'other' });
    expect(user!.verify('main')).toBe(true);
    expect(user!.verifyRecovery('other')).toBe(true);
  });

  it('rejects invalid options', async () => {
    const { User } = await createUser();
    expect(() => useBcrypt(User, { rounds: 3 })).toThrow(RangeError);
    expect(() => useBcrypt(User, { rounds: 4.5 })).toThrow(RangeError);
    expect(() => useBcrypt(User, { field: '   ' })).toThrow(TypeError);
    expect(() => useBcrypt(User, { compare: '' })).toThrow(TypeError);
    expect(() => useBcrypt(User, { field: 'missing' })).toThrow('not defined');
    expect(() => useBcrypt(User, { rounds: rounds + 1 })).toThrow('already registered');
    expect(() => useBcrypt(undefined as never)).toThrow(TypeError);
  });

  it('never replaces the methods of the model, and adds nothing when it fails', async () => {
    const Post = sequelize.define('Post', { password: DataTypes.STRING });
    Object.assign(Post.prototype as object, { authenticateAsync: () => true });
    expect(() => useBcrypt(Post, { rounds })).toThrow('already defined');
    expect(Post.prototype).not.toHaveProperty('authenticate');
    expect(Post.hasHook('beforeSave')).toBeFalsy();
  });
});

describe('types', () => {
  it('works with classes', async () => {
    class Account extends Model<InferAttributes<Account>, InferCreationAttributes<Account>> {
      declare id: CreationOptional<number>;
      declare password: string;
      declare authenticate: BcryptCompareMethod;
      declare authenticateAsync: BcryptCompareAsyncMethod;
    }
    Account.init(
      { id: { type: DataTypes.INTEGER, primaryKey: true }, password: DataTypes.STRING },
      { sequelize },
    );
    useBcrypt(Account, { rounds });
    await sequelize.sync();
    const account = await Account.create({ password: 'first' });
    expectTypeOf(account.authenticateAsync('first')).resolves.toBeBoolean();
    expect(await account.authenticateAsync('first')).toBe(true);
  });

  it('knows the methods of the model it returns', async () => {
    const { User } = await createUser();
    const Named = useBcrypt(User, { rounds, compare: 'verify' });
    type Instance = InstanceType<typeof Named>;
    expectTypeOf<Instance['verify']>().returns.toBeBoolean();
    expectTypeOf<Instance['verifyAsync']>().returns.resolves.toBeBoolean();
    // @ts-expect-error -- it is not one of the methods
    expect((await Named.create({})).other).toBeUndefined();
  });
});
