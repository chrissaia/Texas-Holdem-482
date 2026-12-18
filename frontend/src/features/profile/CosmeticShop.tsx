import { useEffect, useRef, useState } from 'react'
import { changeCosmetic, getShop } from './api'
import { useProfile } from './context'
import type { CosmeticCategory, ShopItem, ShopState } from './types'
import './cosmetics.css'

const categories: { id: CosmeticCategory; heading: string; defaultName: string }[] = [
  { id: 'avatar', heading: 'Avatars', defaultName: 'Profile Avatar' },
  { id: 'felt', heading: 'Table felt', defaultName: 'Classic Green' },
  { id: 'cards', heading: 'Card colors', defaultName: 'Classic Cards' },
]

function Preview({ category, item, avatar, initials }: {
  category: CosmeticCategory; item: ShopItem | null; avatar: string | null; initials: string
}) {
  if (category === 'avatar') {
    const src = item ? item.image_url : avatar
    return <div className="shop-preview" aria-hidden="true">
      <span className="shop-avatar">{src ? <img src={src} alt="" /> : initials}</span>
    </div>
  }
  if (category === 'felt') {
    return <div className="shop-preview" data-felt={item?.id} aria-hidden="true"><span className="shop-felt" /></div>
  }
  return <div className="shop-preview" data-card-color={item?.id} aria-hidden="true">
    <span className="shop-card-back" /><span className="shop-card-face">A <span>♥</span></span>
  </div>
}

export function CosmeticShop() {
  const { walletBalance, update, syncWallet } = useProfile()
  const [shop, setShop] = useState<ShopState | null>(null)
  const [attempt, setAttempt] = useState(0)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const busy = useRef(false)

  useEffect(() => {
    let active = true
    void getShop().then(value => {
      if (!Array.isArray(value.items) || !Array.isArray(value.owned) || !value.profile?.cosmetics)
        throw new Error('Invalid shop response')
      if (active) setShop(value)
    }).catch(() => {
      if (active) setError('We could not load the shop.')
    })
    return () => { active = false }
  }, [attempt])

  async function select(category: CosmeticCategory, item: ShopItem | null, name: string) {
    if (!shop || busy.current) return
    busy.current = true
    setPending(true)
    setError('')
    setNotice('')
    const action = item && !shop.owned.includes(item.id) ? 'buy' : 'equip'
    try {
      const value = await changeCosmetic(action, category, item?.id ?? null, shop.csrf_token)
      setShop(value)
      update(value.profile)
      syncWallet?.(value.profile.id, value.profile.chip_balance)
      setNotice(value.profile.cosmetics[category] === (item?.id ?? null)
        ? `${name} equipped.` : `${name} is already in your collection.`)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'We could not save your selection.')
    } finally {
      busy.current = false
      setPending(false)
    }
  }

  const balance = walletBalance ?? shop?.profile.chip_balance ?? 0
  return (
    <section className="panel cosmetic-shop" aria-labelledby="cosmetic-shop-title">
      <div className="shop-heading">
        <h2 id="cosmetic-shop-title">Cosmetics</h2>
        <p className="muted">Buy once, equip anytime. Felt and card colors appear in your game view.</p>
      </div>
      {error && <p className="field-error" role="alert">{error}</p>}
      {notice && <p className="shop-notice" role="status">{notice}</p>}
      {shop ? categories.map(({ id, heading, defaultName }) => (
        <section key={id} className="shop-category" aria-labelledby={`shop-${id}`}>
          <h3 id={`shop-${id}`}>{heading}</h3>
          <ul className="shop-items">
            {[null, ...shop.items.filter(item => item.category === id)].map(item => {
              const name = item?.name ?? defaultName
              const equipped = shop.profile.cosmetics[id] === (item?.id ?? null)
              const owned = !item || shop.owned.includes(item.id)
              const price = item?.price ?? 0
              const priceLabel = `${price.toLocaleString('en-US')} chips`
              return <li key={item?.id ?? 'default'} className="shop-item" data-equipped={equipped || undefined}>
                <Preview category={id} item={item}
                  avatar={shop.profile.cosmetics.avatar ? null : shop.profile.avatar_url}
                  initials={shop.profile.username.slice(0, 2).toUpperCase()} />
                <strong>{name}</strong>
                <button type="button" className={`button${owned ? '' : ' primary'}`}
                  disabled={pending || equipped || (!owned && price > balance)}
                  aria-label={equipped ? `${name} equipped` : owned ? `Equip ${name}` : `Buy ${name} for ${priceLabel}`}
                  onClick={() => void select(id, item, name)}>
                  {equipped ? 'Equipped' : owned ? 'Equip' : `Buy · ${priceLabel}`}
                </button>
              </li>
            })}
          </ul>
        </section>
      )) : error ? (
        <button type="button" className="button" onClick={() => { setError(''); setAttempt(value => value + 1) }}>Retry shop</button>
      ) : <p role="status">Loading shop…</p>}
    </section>
  )
}
