import bcryptjs from 'bcryptjs';
import type { BulkRecordError, CreateOptions, Model, ModelStatic, UpdateOptions } from 'sequelize';

import { BcryptError, createTooLongError, errors } from './errors.ts';
import type {
  BcryptCompareAsyncMethod,
  BcryptCompareMethod,
  BcryptImplementation,
  BcryptMethods,
  BcryptOptions,
  CompareOptions,
} from './types.ts';

const MAX_BYTES = 72;

const DEFAULTS = {
  field: 'password',
  rounds: 12,
  compare: 'authenticate',
  rehash: false,
  truncate: false,
  bcrypt: bcryptjs as BcryptImplementation,
};

type Config = typeof DEFAULTS;
type ValidationOptions = Parameters<Model['validate']>[0];

/** What the hooks receive, besides the types of Sequelize. */
interface HookOptions {
  instance?: Model;
  individualHooks?: boolean;
  validate?: boolean;
  skip?: string[];
}

interface Registration {
  config: Config;
  compareMethods: Set<string>;
}

const registrations = new WeakMap<ModelStatic<Model>, Map<string, Registration>>();

function readOptions(options: BcryptOptions): Config {
  const given = Object.entries(options).filter(([, value]) => value !== undefined);
  const config: Config = { ...DEFAULTS, ...Object.fromEntries(given) };

  if (!config.field.trim()) throw new TypeError('The bcrypt field name must not be empty');
  if (!config.compare.trim()) {
    throw new TypeError('The bcrypt comparison method name must not be empty');
  }
  if (!Number.isInteger(config.rounds) || config.rounds < 4 || config.rounds > 31) {
    throw new RangeError('The bcrypt rounds option must be an integer between 4 and 31');
  }
  return config;
}

async function runHash(plainValue: string, { bcrypt, field, rounds }: Config): Promise<string> {
  try {
    return await bcrypt.hash(plainValue, rounds);
  } catch (error) {
    throw new BcryptError(`Failed to hash ${field}`, { cause: error });
  }
}

/** Reads the cost from a hash such as "$2b$12$...". */
const getRounds = (hash: string): number => Number(/^\$2[abxy]?\$(\d\d)\$/.exec(hash)?.[1]);

/** Adds the hooks that hash an attribute before it reaches the database. */
function addHooks(model: ModelStatic<Model>, config: Config): void {
  const { field, truncate } = config;
  const name = `sequelizeBcrypt:${field}`;
  // The hash that each instance got from here. An instance keeps it when the database refuses to
  // save it, and hashing it again at the next attempt would change the password
  const hashes = new WeakMap<Model, string>();

  const hash = async (value: unknown): Promise<string> => {
    if (typeof value !== 'string') {
      throw new TypeError(`The bcrypt field "${field}" must contain a string`);
    }
    if (!truncate && Buffer.byteLength(value) > MAX_BYTES) throw createTooLongError(field);
    return runHash(value, config);
  };

  const isHashed = (instance: Model): boolean =>
    hashes.has(instance) && hashes.get(instance) === instance.getDataValue(field);

  const hashInstance = async (instance: Model): Promise<void> => {
    // Not `get` and `set`, because the model can define its own, for example to hide the hash
    const value: unknown = instance.getDataValue(field);
    if (value === null || value === undefined || isHashed(instance)) return;
    const newHash = await hash(value);
    instance.setDataValue(field, newHash);
    hashes.set(instance, newHash);
  };

  // Validators such as `len` are about the password, and Sequelize runs them again after the hooks
  model.addHook('beforeValidate', name, (instance: Model, options: unknown) => {
    const validation = options as HookOptions;
    if (isHashed(instance)) validation.skip = [...(validation.skip ?? []), field];
  });

  // Also runs for each instance of `update` with `individualHooks`
  model.addHook('beforeSave', name, async (instance: Model) => {
    if (instance.changed(field as never)) await hashInstance(instance);
  });

  // `upsert` reads the values right after this hook, and too early for `beforeUpsert`
  model.addHook('afterValidate', name, async (instance: Model, options: unknown) => {
    if ((options as HookOptions).instance === instance) await hashInstance(instance);
  });

  model.addHook('beforeUpsert', name, (_: unknown, options: unknown) => {
    const { instance } = options as HookOptions;
    const value: unknown = instance?.getDataValue(field);
    if (!instance || value === null || value === undefined || isHashed(instance)) return;
    throw new BcryptError(`Cannot hash ${field} in an upsert without validation`);
  });

  model.addHook(
    'beforeBulkCreate',
    name,
    async (instances: readonly Model[], options: CreateOptions & HookOptions) => {
      // Sequelize then saves each instance, with `beforeSave`
      if (options.individualHooks) return;
      if (options.validate) {
        await validateAll(instances, options);
        // They are valid, and their hashes would not be
        options.validate = false;
      }
      await Promise.all(instances.map(hashInstance));
    },
  );

  model.addHook('beforeBulkUpdate', name, async (options: unknown) => {
    const { attributes, individualHooks } = options as UpdateOptions &
      HookOptions & { attributes: Record<string, unknown> };
    const value = attributes[field];
    if (individualHooks || value === null || value === undefined) return;
    attributes[field] = await hash(value);
  });
}

/** Validates as `bulkCreate` does, but before the hashes replace the passwords. */
async function validateAll(instances: readonly Model[], options: CreateOptions): Promise<void> {
  const failures: BulkRecordError[] = [];
  await Promise.all(
    instances.map(async (instance) => {
      try {
        await instance.validate({ ...options, hooks: false } as ValidationOptions);
      } catch (error) {
        failures.push(new errors.BulkRecordError(error as Error, instance as never));
      }
    }),
  );
  if (failures.length > 0) throw new errors.AggregateError(failures);
}

function addCompareMethods(model: ModelStatic<Model>, config: Config): void {
  const { bcrypt, compare, field } = config;
  const compareAsync = `${compare}Async`;

  for (const name of [compare, compareAsync]) {
    if (Object.hasOwn(model.prototype as object, name)) {
      throw new Error(`The comparison method "${name}" is already defined on the model`);
    }
  }

  const readHash = (instance: Model, plainValue: unknown): string | undefined => {
    const value: unknown = instance.getDataValue(field);
    return typeof value === 'string' && typeof plainValue === 'string' ? value : undefined;
  };

  const rehash = async (
    instance: Model,
    plainValue: string,
    hash: string,
    options: CompareOptions,
  ): Promise<void> => {
    const isSaved = !instance.isNewRecord && !instance.changed(field as never);
    if (!isSaved || !(getRounds(hash) < config.rounds)) return;

    const newHash = await runHash(plainValue, config);
    const unscoped = (instance.constructor as ModelStatic<Model>).unscoped();
    const [count] = await unscoped.update(
      { [field]: newHash },
      {
        // Only if nobody has changed the password in the meantime
        where: { ...(instance.where() as object), [field]: hash },
        hooks: false,
        validate: false,
        silent: true,
        // Without the property, Sequelize uses the current transaction if it has a namespace
        ...('transaction' in options ? { transaction: options.transaction ?? null } : {}),
      },
    );
    if (count > 0) instance.set(field, newHash, { raw: true });
  };

  const compareMethod: BcryptCompareMethod = function compareMethod(this: Model, plainValue) {
    const hash = readHash(this, plainValue);
    return hash === undefined ? false : bcrypt.compareSync(plainValue, hash);
  };

  const compareAsyncMethod: BcryptCompareAsyncMethod = async function compareAsyncMethod(
    this: Model,
    plainValue,
    options = {},
  ) {
    const hash = readHash(this, plainValue);
    if (hash === undefined || !(await bcrypt.compare(plainValue, hash))) return false;
    if (config.rehash) await rehash(this, plainValue, hash, options);
    return true;
  };

  for (const [name, value] of [
    [compare, compareMethod],
    [compareAsync, compareAsyncMethod],
  ] as const) {
    Object.defineProperty(model.prototype, name, {
      value,
      writable: false,
      enumerable: false,
      configurable: true,
    });
  }
}

/**
 * Hashes an attribute of a model with bcrypt whenever it is saved, and adds the methods that compare
 * it. It returns the same model, whose type has those methods.
 *
 * @example
 *   const User = useBcrypt(sequelize.define('User', { password: DataTypes.STRING }));
 *   const user = await User.create({ password: 'correct horse' });
 *   await user.authenticateAsync('correct horse'); // true
 */
export function useBcrypt<
  Static extends ModelStatic<Model>,
  const Compare extends string = 'authenticate',
>(
  model: Static,
  options: BcryptOptions<Compare> = {},
): Static & ModelStatic<InstanceType<Static> & BcryptMethods<Compare>> {
  if (!model) throw new TypeError('The required Sequelize model option is missing');
  const result = model as Static & ModelStatic<InstanceType<Static> & BcryptMethods<Compare>>;

  const config = readOptions(options);
  const { field, rounds, compare } = config;
  if (!Object.hasOwn(model.rawAttributes, field)) {
    throw new TypeError(`The bcrypt field "${field}" is not defined on the model`);
  }

  const fields = registrations.get(model) ?? new Map<string, Registration>();
  registrations.set(model, fields);
  const existing = fields.get(field);

  if (existing) {
    if (existing.config.rounds !== rounds) {
      throw new Error(
        `The bcrypt field "${field}" is already registered with ${existing.config.rounds} rounds`,
      );
    }
    if (!existing.compareMethods.has(compare)) {
      addCompareMethods(model, { ...existing.config, compare });
      existing.compareMethods.add(compare);
    }
    return result;
  }

  addCompareMethods(model, config);
  addHooks(model, config);
  fields.set(field, { config, compareMethods: new Set([compare]) });
  return result;
}
