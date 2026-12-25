import bcrypt from 'bcryptjs';
import { env } from '../config/env';
import { userRepository, UserRepository } from '../repositories/user.repository';
import { signAccessToken } from '../middlewares/auth';
import { ConflictError, NotFoundError, UnauthorizedError } from '../utils/errors';
import { AuthUser } from '../types/express';

export interface SignupInput {
  name: string;
  email: string;
  password: string;
}

export interface LoginInput {
  email: string;
  password: string;
}

export interface AuthResponse {
  token: string;
  user: AuthUser;
}

export class AuthService {
  constructor(private readonly users: UserRepository = userRepository) {}

  async signup(input: SignupInput): Promise<AuthResponse> {
    const existing = await this.users.findByEmail(input.email);
    if (existing) {
      throw new ConflictError('An account with this email already exists', 'EMAIL_TAKEN');
    }

    const passwordHash = await bcrypt.hash(input.password, env.BCRYPT_ROUNDS);
    // Self-registration always assigns 'user' role to prevent privilege escalation.
    const created = await this.users.create({
      name: input.name,
      email: input.email,
      passwordHash,
      role: 'user',
    });

    const user: AuthUser = {
      id: created.id,
      name: created.name,
      email: created.email,
      role: created.role,
    };

    return {
      token: signAccessToken(user),
      user,
    };
  }

  async login(input: LoginInput): Promise<AuthResponse> {
    const existing = await this.users.findByEmail(input.email);
    if (!existing) {
      throw new UnauthorizedError('Invalid email or password');
    }

    const match = await bcrypt.compare(input.password, existing.password_hash);
    if (!match) {
      throw new UnauthorizedError('Invalid email or password');
    }

    const user: AuthUser = {
      id: existing.id,
      name: existing.name,
      email: existing.email,
      role: existing.role,
    };

    return {
      token: signAccessToken(user),
      user,
    };
  }

  async getProfile(userId: string) {
    const user = await this.users.findById(userId);
    if (!user) {
      throw new NotFoundError('User not found');
    }
    return user;
  }
}

export const authService = new AuthService();
