import { hash, verify } from '@node-rs/argon2';

const options = {
  memoryCost: 65536,
  timeCost: 3,
  parallelism: 1
};

export function hashPassword(password: string): Promise<string> {
  return hash(password, options);
}

export function verifyPassword(hashValue: string, password: string): Promise<boolean> {
  return verify(hashValue, password);
}
