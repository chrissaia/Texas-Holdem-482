/**
 * Module: components/AppLayout.tsx.
 * Implement AppLayout for the shared application feature and its importing components.
 */
import { useProfile } from "../features/profile/context";
import type { ProfileSummary } from "../features/profile/types";
import "../features/profile/profile.css";
import type { ReactNode } from "react";
import { Link, useLocation } from "react-router-dom";
import { AdminLink } from "../features/moderation/AdminLink";
import type { Host } from "../features/tables/types";
import { FriendsOnline } from "../features/friends/FriendsOnline";
import logo from "../assets/figma/geometric-chip-mark.svg";
import house from "../assets/figma/house.svg";
import spade from "../assets/figma/spade.svg";
import grid from "../assets/figma/layout-grid.svg";
import users from "../assets/figma/users.svg";
import message from "../assets/figma/message-circle.svg";
import trophy from "../assets/figma/trophy.svg";
import chart from "../assets/figma/chart-no-axes-combined.svg";
import award from "../assets/figma/award.svg";
import book from "../assets/figma/book-open.svg";
import chips from "../assets/figma/circle-plus.svg";
import settings from "../assets/figma/settings.svg";
import avatar from "../assets/figma/avatar-surface.svg";
import avatarSmall from "../assets/figma/avatar-surface1.svg";
import online from "../assets/figma/online-presence.svg";
import search from "../assets/figma/search.svg";
import bell from "../assets/figma/bell.svg";
import { ProfileMenu } from "./ProfileMenu";

const navigation = [
  ["Play Poker", spade],
  ["Lobby", grid],
  ["Friends", users],
  ["Messages", message],
  ["Leaderboard", trophy],
  ["Statistics", chart],
  ["Achievements", award],
  ["Tutorial", book],
  ["Store / Get Chips", chips],
  ["Settings", settings],
];

/** Render the app layout interface and its current state. */
export function AppLayout({
  host,
  summary,
  children,
  onSignedOut,
  canManageAds = false,
  isAdmin = false,
}: {
  host: Host | null;
  summary?: ProfileSummary | null;
  children: ReactNode;
  onSignedOut: () => void;
  canManageAds?: boolean;
  isAdmin?: boolean;
}) {
  const { pathname } = useLocation();
  const playing = /^\/tables\/\d+\/play\/?$/.test(pathname);
  const { profile, walletBalance } = useProfile();
  const account = profile || summary;
  const chips = walletBalance ?? account?.chip_balance;
  const initials = host?.username.slice(0, 2).toUpperCase() || "-";
  return (
    <div className="app-shell">
      <a className="skip-link" href="#main-content">
        Skip to content
      </a>
      <aside className="sidebar">
        <Link className="brand" to="/" aria-label="RIVR home">
          <img src={logo} alt="" />
          <span>RIVR</span>
        </Link>
        <nav className="primary-nav" aria-label="Main navigation">
          <Link
            to="/"
            className={`nav-item ${pathname === "/" ? "active" : ""}`}
          >
            <img src={house} alt="" />
            Home
          </Link>
          {navigation.map(/* Convert this item into the value or UI element expected by the collection. */ ([label, icon]) => {
            const routes: Record<string, string> = {
              "Play Poker": "/play",
              Lobby: "/lobby",
              Friends: "/friends",
              Settings: "/settings",
              "Store / Get Chips": "/rewards",
              Achievements: "/achievements",
              Leaderboard: "/leaderboard",
              Statistics: "/statistics",
              Tutorial: "/tutorial",
              Messages: "/messages",
            };
            const route = routes[label];
            const active =
              pathname === route ||
              (label === "Play Poker" && playing) ||
              (label === "Lobby" && pathname.startsWith("/tables") && !playing);
            return route ? (
              <Link
                key={label}
                to={route}
                className={`nav-item ${active ? "active" : ""}`}
                aria-current={active ? "page" : undefined}
              >
                <img src={icon} alt="" />
                {label}
              </Link>
            ) : (
              <span
                key={label}
                className="nav-item unavailable"
                aria-disabled="true"
                title="Coming in a later story"
              >
                <img src={icon} alt="" />
                {label}
              </span>
            );
          })}
          <AdminLink isAdmin={!!host && isAdmin} className="nav-item" />
        </nav>
        <div className="sidebar-note">
          <Link className="eyebrow" to="/disclaimer">PLAY MONEY ONLY</Link>
          <p>All stakes use virtual chips.</p>
          <Link to="/disclaimer">Read the disclaimer</Link>
        </div>
        <div className="account-summary">
          <Link to={host ? "/settings" : "/login"} aria-label={host ? "Edit profile and avatar" : "Sign in to your account"} className="avatar avatar-large">
            <img
              src={account?.avatar_url || avatar}
              alt=""
              className={
                account?.avatar_url ? "shell-uploaded-avatar" : undefined
              }
            />
            {!account?.avatar_url && <span>{initials}</span>}
            {host && <img className="presence" src={online} alt="Signed in" />}
          </Link>
          {host && chips !== undefined && (
            <Link className="shell-balance" to="/rewards">
              {chips.toLocaleString("en-US")} virtual chips
            </Link>
          )}
          <p>{host?.username || "Not signed in"}</p>
          {host ? (
            <span className="muted">Registered player</span>
          ) : (
            <Link className="muted" to="/login">
              Sign in to host a table
            </Link>
          )}
        </div>
      </aside>
      <div className="app-body">
        <header className="topbar">
          <div className="global-search" aria-disabled="true">
            <img src={search} alt="" />
            <span>Search players, tables…</span>
            <span className="shortcut">⌘ K</span>
          </div>
          <div className="account-controls">
            <Link className="mobile-lobby-link" to="/play">Play</Link>
            <AdminLink isAdmin={!!host && isAdmin} className="mobile-settings-link" />
            <Link className="mobile-lobby-link" to="/lobby">
              Lobby
            </Link>
            <Link className="mobile-settings-link" to="/friends">
              Friends
            </Link>
            <Link className="mobile-settings-link" to="/messages">
              Messages
            </Link>
            <Link className="mobile-settings-link" to="/rewards">
              Chips
            </Link>
            <Link className="mobile-settings-link" to="/leaderboard">
              Ranks
            </Link>
            <Link className="mobile-settings-link" to="/achievements">
              Trophies
            </Link>
            <Link className="mobile-settings-link" to="/statistics">
              Stats
            </Link>
            <Link className="mobile-settings-link" to="/tutorial">
              Rules
            </Link>
            <Link className="mobile-settings-link" to="/settings">
              Settings
            </Link>
            <span className="unavailable" title="Notifications coming later">
              <img src={bell} alt="Notifications unavailable" />
            </span>
            {host && <FriendsOnline key={host.id} />}
            {host && chips !== undefined && (
              <Link className="shell-balance" to="/rewards">
                {chips.toLocaleString("en-US")} chips
              </Link>
            )}
            <span className="account-label">
              {host?.username || "Welcome to RIVR"}
            </span>
            <ProfileMenu key={`${host?.id ?? "anonymous"}:${pathname}`} signedIn={!!host} canManageAds={canManageAds} onSignedOut={onSignedOut}>
            <span className="avatar avatar-small">
              <img
                src={account?.avatar_url || avatarSmall}
                alt=""
                className={
                  account?.avatar_url ? "shell-uploaded-avatar" : undefined
                }
              />
              {!account?.avatar_url && <span>{initials}</span>}
            </span>
            </ProfileMenu>
          </div>
        </header>
        <main id="main-content" className="page-content">
          {children}
        </main>
      </div>
    </div>
  );
}
