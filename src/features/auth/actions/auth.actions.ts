'use server';

import { createClient } from '@/lib/supabase/server';
import { redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';
import { ROUTES } from '@/config/routes';
import { consumeAuthQuota, QuotaError } from '@/lib/security-quota';
import { loginSchema, registerSchema } from '../types/auth.types';
import type { ActionState } from '@/types/global';

async function checkAuthQuota(
  operation: 'login' | 'register',
  email: string
): Promise<ActionState | undefined> {
  try {
    await consumeAuthQuota(operation, email);
  } catch (error) {
    if (!(error instanceof QuotaError)) throw error;
    return {
      success: false,
      error: { _form: [error.message] },
      status: error.status,
      retryAfter: error.retryAfter,
    };
  }
}

/**
 * Sign in using email and password.
 */
export async function login(
  _prevState: ActionState | null,
  formData: FormData
): Promise<ActionState> {
  const rawData = {
    email: formData.get('email'),
    password: formData.get('password'),
  };

  const parsed = loginSchema.safeParse(rawData);
  if (!parsed.success) {
    return {
      success: false,
      error: parsed.error.flatten().fieldErrors,
    };
  }

  const quotaError = await checkAuthQuota('login', parsed.data.email);
  if (quotaError) return quotaError;

  const supabase = await createClient();
  const { data: authData, error } = await supabase.auth.signInWithPassword({
    email: parsed.data.email,
    password: parsed.data.password,
  });

  if (error) {
    return {
      success: false,
      error: { _form: [error.message] },
    };
  }

  // Atomically claim pending invitation if user has confirmed email
  if (authData?.user?.email_confirmed_at && authData.user.email) {
    try {
      const { error: claimError } = await supabase.rpc(
        'claim_team_invitation',
        {
          p_user_id: authData.user.id,
          p_email: authData.user.email,
        }
      );
      if (claimError) {
        console.warn('⚠️ [login] Error auto-claiming invitation:', claimError);
      }
    } catch (claimErr) {
      console.warn('⚠️ [login] Exception auto-claiming invitation:', claimErr);
    }
  }

  revalidatePath('/', 'layout');
  redirect(ROUTES.dashboard);
}

/**
 * Sign up a new user using email and password.
 */
export async function register(
  _prevState: ActionState | null,
  formData: FormData
): Promise<ActionState> {
  const rawData = {
    email: formData.get('email'),
    password: formData.get('password'),
    fullName: formData.get('fullName'),
  };

  const parsed = registerSchema.safeParse(rawData);
  if (!parsed.success) {
    return {
      success: false,
      error: parsed.error.flatten().fieldErrors,
    };
  }

  const quotaError = await checkAuthQuota('register', parsed.data.email);
  if (quotaError) return quotaError;

  const supabase = await createClient();
  const { error } = await supabase.auth.signUp({
    email: parsed.data.email,
    password: parsed.data.password,
    options: {
      data: {
        full_name: parsed.data.fullName,
      },
    },
  });

  if (error) {
    return {
      success: false,
      error: { _form: [error.message] },
    };
  }

  revalidatePath('/', 'layout');
  redirect(ROUTES.dashboard);
}

/**
 * Sign out the current user and redirect to login.
 */
export async function signOut(): Promise<void> {
  const supabase = await createClient();
  await supabase.auth.signOut();
  revalidatePath('/', 'layout');
  redirect(ROUTES.login);
}
