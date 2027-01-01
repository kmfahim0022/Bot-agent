import type { Request, Response, NextFunction } from 'express';
import type { DecodedIdToken } from 'firebase-admin/auth';
import { and, eq } from 'drizzle-orm';
import { adminAuth } from '../lib/firebase-admin.ts';
import { db } from '../../db/index.ts';
import { chatAdministrators, chatOwners, users } from '../../db/schema.ts';
import { logger } from '../utils/logger.ts';

export interface AuthenticatedUser {
  id: number;
  uid: string;
  email: string;
  displayName: string;
  telegramUserId: string | null;
  telegramUsername: string | null;
  role: string;
  preferredLanguage: string;
}

export interface AuthRequest extends Request {
  firebaseUser?: DecodedIdToken;
  dbUser?: AuthenticatedUser;
}

export async function getOrCreateUser(uid: string, email: string, displayName = ''): Promise<AuthenticatedUser> {
  try {
    const result = await db
      .insert(users)
      .values({
        uid,
        email: email || `${uid}@firebase.local`,
        displayName: displayName || email.split('@')[0] || 'Operator',
      })
      .onConflictDoUpdate({
        target: users.uid,
        set: {
          email: email || `${uid}@firebase.local`,
          updatedAt: new Date(),
        },
      })
      .returning();
    return result[0];
  } catch (error) {
    logger.error('auth', 'Database user upsert failed', { error: String(error) });
    throw new Error('Database query failed. Please try again later.', { cause: error });
  }
}

export const requireAuth = async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Unauthorized: Missing token' });
    return;
  }

  const token = authHeader.slice('Bearer '.length).trim();
  if (!token) {
    res.status(401).json({ error: 'Unauthorized: Empty token' });
    return;
  }

  try {
    const decoded = await adminAuth.verifyIdToken(token);
    req.firebaseUser = decoded;
    req.dbUser = await getOrCreateUser(decoded.uid, decoded.email ?? '', decoded.name ?? '');
    next();
  } catch (error) {
    logger.warn('auth', 'Token verification failed', { error: String(error) });
    res.status(401).json({ error: 'Unauthorized: Invalid or expired session token' });
  }
};

export type AdminPermissionKey =
  | 'owner_only'
  | 'canManageModeration'
  | 'canManageTranslation'
  | 'canManageAutomation'
  | 'canManageReactions'
  | 'canPublish'
  | 'canViewLogs';

export interface ChatAccessResult {
  allowed: boolean;
  isOwner: boolean;
  role: string;
}

export async function checkChatAccess(
  userId: number,
  chatId: number,
  requiredPermission?: AdminPermissionKey,
): Promise<ChatAccessResult> {
  const ownerRows = await db
    .select()
    .from(chatOwners)
    .where(and(eq(chatOwners.chatId, chatId), eq(chatOwners.userId, userId)))
    .limit(1);

  if (ownerRows.length > 0) {
    return { allowed: true, isOwner: true, role: 'owner' };
  }

  if (requiredPermission === 'owner_only') {
    return { allowed: false, isOwner: false, role: 'none' };
  }

  const adminRows = await db
    .select()
    .from(chatAdministrators)
    .where(and(eq(chatAdministrators.chatId, chatId), eq(chatAdministrators.userId, userId)))
    .limit(1);

  if (adminRows.length === 0) {
    return { allowed: false, isOwner: false, role: 'none' };
  }

  const admin = adminRows[0];
  if (!requiredPermission) {
    return { allowed: true, isOwner: false, role: admin.roleName };
  }

  const hasPerm = Boolean(admin[requiredPermission]);
  return { allowed: hasPerm, isOwner: false, role: admin.roleName };
}
