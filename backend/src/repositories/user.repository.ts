import { DbClient, pool } from '../config/db';
import { UserRole } from '../types/express';

export interface UserRecord {
  id: string;
  name: string;
  email: string;
  password_hash: string;
  role: UserRole;
  created_at: Date;
  updated_at: Date;
}

export interface CreateUserInput {
  name: string;
  email: string;
  passwordHash: string;
  role?: UserRole;
}

export class UserRepository {
  async findByEmail(email: string, db: DbClient = pool): Promise<UserRecord | null> {
    const { rows } = await db.query<UserRecord>(
      `SELECT id, name, email, password_hash, role, created_at, updated_at
       FROM users
       WHERE LOWER(email) = LOWER($1)
       LIMIT 1`,
      [email]
    );
    return rows[0] ?? null;
  }

  async findById(id: string, db: DbClient = pool): Promise<Omit<UserRecord, 'password_hash'> | null> {
    const { rows } = await db.query<Omit<UserRecord, 'password_hash'>>(
      `SELECT id, name, email, role, created_at, updated_at
       FROM users
       WHERE id = $1
       LIMIT 1`,
      [id]
    );
    return rows[0] ?? null;
  }

  async create(input: CreateUserInput, db: DbClient = pool): Promise<Omit<UserRecord, 'password_hash'>> {
    const { rows } = await db.query<Omit<UserRecord, 'password_hash'>>(
      `INSERT INTO users (name, email, password_hash, role)
       VALUES ($1, LOWER($2), $3, $4)
       RETURNING id, name, email, role, created_at, updated_at`,
      [input.name, input.email, input.passwordHash, input.role ?? 'user']
    );
    return rows[0];
  }
}

export const userRepository = new UserRepository();
