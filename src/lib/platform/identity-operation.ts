import { NextResponse } from 'next/server'
import type { SupabaseClient } from '@supabase/supabase-js'

type IdentityOperation = 'owner_update' | 'member_create' | 'member_update' | 'member_invite' | 'owner_invite'

export async function withIdentityOperation(
  db: SupabaseClient,
  accountId: string,
  actorId: string,
  operation: IdentityOperation,
  run: (markMutationStarted: () => void, markMutationNotApplied: () => void) => Promise<NextResponse>,
): Promise<NextResponse> {
  let result
  try {
    result = await db.rpc('begin_platform_identity_operation', {
      p_account_id: accountId, p_actor_user_id: actorId, p_operation: operation,
    })
  } catch (error) {
    console.error('[platform identity operation] begin result uncertain:', error)
    return NextResponse.json({ code: 'IDENTITY_REVIEW_REQUIRED' }, { status: 500 })
  }
  const { data: id, error } = result
  if (error) {
    if (error.code === '42501') return NextResponse.json({ code: 'IDENTITY_SETUP_REQUIRED' }, { status: 403 })
    if (error.code === '55000') return NextResponse.json({ code: 'IDENTITY_OPERATION_PENDING' }, { status: 409 })
    if (error.code === '22023') throw error
    console.error('[platform identity operation] begin result uncertain:', error)
    return NextResponse.json({ code: 'IDENTITY_REVIEW_REQUIRED' }, { status: 500 })
  }
  if (typeof id !== 'string') {
    console.error('[platform identity operation] begin returned no operation id')
    return NextResponse.json({ code: 'IDENTITY_REVIEW_REQUIRED' }, { status: 500 })
  }
  let mutationStarted = false
  const finish = async () => {
    const { error: finishError } = await db.rpc('finish_platform_identity_operation', {
      p_operation_id: id, p_actor_user_id: actorId,
    })
    if (finishError) throw finishError
  }
  let response: NextResponse
  try {
    response = await run(
      () => { mutationStarted = true },
      () => { mutationStarted = false },
    )
  } catch (error) {
    if (!mutationStarted) {
      try {
        await finish()
      } catch (finishError) {
        console.error('[platform identity operation] could not finish:', id, finishError)
        return NextResponse.json({ code: 'IDENTITY_REVIEW_REQUIRED' }, { status: 500 })
      }
      throw error
    }
    console.error('[platform identity operation] outcome uncertain:', id, error)
    return NextResponse.json({ code: 'IDENTITY_REVIEW_REQUIRED' }, { status: 500 })
  }
  if (!response.ok && mutationStarted) {
    console.error('[platform identity operation] incomplete:', id, response.status)
    return NextResponse.json({ code: 'IDENTITY_REVIEW_REQUIRED' }, { status: 409 })
  }
  try {
    await finish()
  } catch (error) {
    console.error('[platform identity operation] could not finish:', id, error)
    return NextResponse.json({ code: 'IDENTITY_REVIEW_REQUIRED' }, { status: 500 })
  }
  return response
}
