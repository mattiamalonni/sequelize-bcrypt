import type { Model, ModelStatic, Transaction } from 'sequelize';

/** The functions to use, which are the ones of `bcryptjs` and of the faster, native `bcrypt`. */
export interface BcryptImplementation {
  hash: (value: string, rounds: number) => Promise<string>;
  compare: (value: string, hash: string) => Promise<boolean>;
  compareSync: (value: string, hash: string) => boolean;
}

export interface BcryptOptions<Compare extends string = string> {
  /** The attribute to hash, `password` by default. */
  field?: string;
  /** The cost of a hash, from 4 to 31. Each one more doubles the time. It is 12 by default. */
  rounds?: number;
  /** The name of the method that compares a value, `authenticate` by default. */
  compare?: Compare;
  /**
   * Whether the asynchronous comparison saves a new hash when the current one has a lower cost than
   * `rounds`. Use it to increase `rounds` without asking users to change their password.
   */
  rehash?: boolean;
  /**
   * Whether to accept values longer than 72 bytes. They are rejected by default, because bcrypt
   * ignores the rest: two of them that start in the same way would be the same password.
   */
  truncate?: boolean;
  /** Replaces `bcryptjs`, for example with the native `bcrypt`. */
  bcrypt?: BcryptImplementation;
}

export interface CompareOptions {
  /** The transaction in which to save the new hash, with `rehash`. */
  transaction?: Transaction | null;
}

/** Blocks Node.js until it ends. In a server, prefer the asynchronous one. */
export type BcryptCompareMethod = (plainValue: string) => boolean;
export type BcryptCompareAsyncMethod = (
  plainValue: string,
  options?: CompareOptions,
) => Promise<boolean>;

/** The methods added to the instances: `authenticate` and `authenticateAsync` by default. */
export type BcryptMethods<Compare extends string = 'authenticate'> = {
  [Name in Compare]: BcryptCompareMethod;
} & {
  [Name in `${Compare}Async`]: BcryptCompareAsyncMethod;
};

/** A model whose instances have the methods that compare a value. */
export type BcryptModelStatic<
  T extends Model = Model,
  Compare extends string = 'authenticate',
> = ModelStatic<T & BcryptMethods<Compare>>;
