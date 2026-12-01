/**
 * Module: src/App.tsx.
 * Implement App for the shared application feature and its importing components.
 */
import { useCallback, useEffect, useState } from "react";
import {
  BrowserRouter,
  Link,
  Navigate,
  Outlet,
  Route,
  Routes,
  useLocation,
} from "react-router-dom";
import { AppLayout } from "./components/AppLayout";
import { GuestPage } from "./features/auth/GuestPage";
import { FriendsPage } from "./features/friends/FriendsPage";
import { RegisterPage } from "./features/auth/RegisterPage";
import { SignInPage } from "./features/auth/SignInPage";
import { getCreationContext } from "./features/tables/api";
import { CreateTablePage } from "./features/tables/CreateTablePage";
import { LobbyPage } from "./features/tables/LobbyPage";
import { TableDetailPage } from "./features/tables/TableDetailPage";
import type { CreationContext } from "./features/tables/types";
import { ThemeProvider } from "./features/themes/ThemeProvider";
import { SettingsPage } from "./features/themes/SettingsPage";
import { ProfileProvider } from "./features/profile/ProfileProvider";
import { ManageAdsPage } from "./features/profile/ManageAdsPage";
import { RewardsPage } from "./features/profile/RewardsPage";
import { AchievementsPage } from "./features/achievements/AchievementsPage";
import { LeaderboardPage } from "./features/leaderboard/LeaderboardPage";
import { RewardNotifications } from "./features/achievements/RewardNotifications";
import { StatisticsPage } from "./features/statistics/StatisticsPage";
import { RulesPage } from "./features/rules/RulesPage";
import { DisclaimerPage } from "./features/disclaimer/DisclaimerPage";
import { MessagesPage } from "./features/messages/MessagesPage";
import { SpectatorPage } from "./features/tables/SpectatorPage";
import { AdminDashboard } from "./features/moderation/AdminDashboard";
import { GamePage } from "./features/tables/GamePage";
import { PlayPokerPage } from "./features/tables/PlayPokerPage";
import "./App.css";

/** Render the app routes interface and its current state. */
export function AppRoutes() {
  const { pathname } = useLocation();
  const [context, setContext] = useState<CreationContext | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const refresh = useCallback(/* Provide a stable callback for the dependent component operations. */ () => {
    setLoading(true);
    setError("");
    setAttempt(/* Handle the setAttempt callback using the current operation's state. */ (n) => n + 1);
  }, []);
  useEffect(/* Synchronize component state with external data and release resources on cleanup. */ () => {
    let active = true;
    getCreationContext()
      .then(/* Apply the successful asynchronous result to the current operation. */ (value) => {
        if (active) setContext(value);
      })
      .catch(/* Handle the failed operation without leaving stale UI feedback. */ () => {
        if (active) {
          setContext(null);
          setError("We could not check your session. Please try again.");
        }
      })
      .finally(/* Release pending state after the asynchronous operation settles. */ () => {
        if (active) setLoading(false);
      });
    return /* Return the derived value for the enclosing operation. */ () => {
      active = false;
    };
  }, [attempt]);
  return (
    <ThemeProvider>
      <ProfileProvider
        accountId={context?.host?.id ?? null}
        registered={!!context?.host}
        identityLoading={loading}
        enabled={pathname === "/settings" || pathname === "/rewards" || pathname === "/lobby" || (pathname.startsWith("/tables/") && pathname !== "/tables/create")}
      >
        {!loading && context?.host && (
          <RewardNotifications key={context.host.id} />
        )}
        <Routes>
          {/* Account screens use their own full-page layout from Figma, without the sidebar. */}
          <Route path="/login" element={<SignInPage onSignedIn={refresh} />} />
          <Route
            path="/register"
            element={<RegisterPage onSignedIn={refresh} />}
          />
          <Route path="/guest" element={<GuestPage onSignedIn={refresh} />} />
          <Route
            element={
              <AppLayout
                host={context?.host ?? null}
                summary={context?.profile_summary}
                canManageAds={context?.can_manage_ads}
                isAdmin={context?.is_admin ?? false}
                onSignedOut={() => { setContext(null); refresh(); }}
              >
                <Outlet />
              </AppLayout>
            }
          >
            <Route
              path="/achievements"
              element={
                <AchievementsPage key={context?.host?.id ?? "anonymous"} />
              }
            />
            <Route
              path="/leaderboard"
              element={
                <LeaderboardPage key={context?.host?.id ?? "anonymous"} />
              }
            />
            <Route path="/statistics" element={<StatisticsPage key={context?.host?.id ?? "anonymous"} />} />
            <Route path="/rewards" element={<RewardsPage />} />
            <Route path="/manage-ads" element={<ManageAdsPage key={context?.host?.id ?? "anonymous"} />} />
            <Route path="/settings" element={<SettingsPage />} />
            <Route path="/lobby" element={<LobbyPage accountId={context?.host?.id} />} />
            <Route path="/play" element={
              loading ? <p role="status">Checking your account…</p> :
                error ? <section className="panel">
                  <p role="alert">{error}</p>
                  <button className="button" type="button" onClick={refresh}>Try again</button>
                  <Link className="button" to="/lobby">Browse tables</Link>
                </section> :
                <PlayPokerPage key={context?.host?.id ?? "anonymous"} registered={!!context?.host} />
            } />
            <Route path="/moderation" element={<AdminDashboard key={context?.host?.id ?? "anonymous"} />} />
            <Route path="/friends" element={<FriendsPage />} />
            <Route path="/messages" element={<MessagesPage key={context?.host?.id ?? "anonymous"} />} />
            <Route path="/tutorial" element={<RulesPage />} />
            <Route path="/disclaimer" element={<DisclaimerPage />} />
            <Route path="/rules" element={<Navigate to="/tutorial" replace />} />
            <Route
              path="/"
              element={
                <section className="panel home-panel">
                  <span className="eyebrow">WELCOME TO RIVR</span>
                  <h1>Make room for your next poker night.</h1>
                  <p className="muted">
                    Choose your seats, set your stakes, and create a public
                    Texas Hold’em table. All stakes use virtual chips.
                  </p>
                  <Link className="button primary" to="/tables/create">
                    Create Table →
                  </Link>
                  <Link className="button" to="/lobby">
                    Browse public tables →
                  </Link>
                </section>
              }
            />
            <Route
              path="/tables/create"
              element={
                <CreateTablePage
                  context={context}
                  loading={loading}
                  error={error}
                  refresh={refresh}
                />
              }
            />
            <Route path="/tables/private" element={<LobbyPage view="mine" key={context?.host?.id ?? "anonymous"} />} />
            <Route path="/tables/:id/watch" element={<SpectatorPage key={`${context?.host?.id ?? "anonymous"}:${pathname}`} />} />
            <Route path="/tables/:id/play" element={<GamePage key={`${context?.host?.id ?? "anonymous"}:${pathname}`} />} />
            <Route path="/tables/:id" element={<TableDetailPage key={context?.host?.id ?? "anonymous"} />} />
            <Route
              path="*"
              element={
                <section className="panel">
                  <h1>Page not found</h1>
                  <Link to="/">Back to RIVR</Link>
                </section>
              }
            />
          </Route>
        </Routes>
      </ProfileProvider>
    </ThemeProvider>
  );
}

/* Render the app interface and its current state. */
export default function App() {
  return (
    <BrowserRouter>
      <AppRoutes />
    </BrowserRouter>
  );
}
