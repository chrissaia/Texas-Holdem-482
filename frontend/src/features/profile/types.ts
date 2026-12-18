/**
 * Module: profile/types.ts.
 * Shared request and response contracts for profile; no runtime behavior.
 */
export type CosmeticCategory = 'avatar' | 'felt' | 'cards'
export type EquippedCosmetics = Record<CosmeticCategory, string | null>

export type ShopItem = {
  id: string
  category: CosmeticCategory
  name: string
  price: number
  image_url: string | null
}

export type Profile = {
  id: number
  username: string
  avatar_url: string | null
  cosmetics?: EquippedCosmetics
  chip_balance: number
  starting_chips_granted_at: string | null
  daily_reward: {
    amount: number
    available: boolean
    next_claim_at: string | null
  }
}
export type ProfileResponse = Profile & { csrf_token: string }
export type ProfileSummary = Pick<Profile, 'avatar_url' | 'chip_balance'>

export type ShopState = {
  items: ShopItem[]
  owned: string[]
  profile: Profile & { cosmetics: EquippedCosmetics }
  csrf_token: string
}
