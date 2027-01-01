import type { Request, Response, NextFunction } from 'express';
import { and, eq } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import { chatAdministrators, chatOwners, users } from '../../db/schema.ts';
import { logger } from '../utils/logger.ts';

export const DEFAULT_OPERATOR_UID = 'afx-operator-workspace';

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
  dbUser?: AuthenticatedUser;
}

export async function getOrCreateDefaultOperator(): Promise<AuthenticatedUser> {
  try {
    const existing = await db
      .select()
      .from(users)
      .where(eq(users.uid, DEFAULT_OPERATOR_UID))
      .limit(1);

    if (existing.length > 0) {
      return existing[0];
    }

    const inserted = await db
      .insert(users)
      .values({
        uid: DEFAULT_OPERATOR_UID,
        email: 'operator@afx-guard.local',
        displayName: 'AFX Operator',
        role: 'owner',
      })
      .onConflictDoUpdate({
        target: users.uid,
        set: { updatedAt: new Date() },
      })
      .returning();

    return inserted[0];
  } catch (error) {
    logger.error('auth', 'Failed to resolve workspace operator in database', { error: String(error) });
    throw new Error('Database query failed. Please try again later.', { cause: error });
  }
}

export const attachOperatorContext = async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
  try {
    req.dbUser = await getOrCreateDefaultOperator();
    next();
  } catch (error) {
    res.status(503).json({
      error: error instanceof Error ? error.message : 'Workspace database unavailable',
    });
  }
};

// Keep alias export for route compatibility
export const requireAuth = attachOperatorContext;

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
