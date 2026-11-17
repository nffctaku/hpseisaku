"use client";

import { type ReactElement, useEffect, useState } from 'react';
import Link from 'next/link';
import { useAuth } from '@/contexts/AuthContext';
import { useClub } from '@/contexts/ClubContext';
import { cn } from '@/lib/utils';
import {
  ArrowLeftRight,
  Trophy,
  Home,
  Newspaper,
  Tv,
  Users,
  Calendar,
  Settings,
  CreditCard,
  LineChart,
  BookOpen,
  Shield,
  Mail,
  LayoutGrid,
  User,
  History,
  BarChart,
  type LucideIcon,
} from 'lucide-react';
import { signOut } from 'firebase/auth';
import { auth } from '@/lib/firebase';

export function Sidebar() {
  const [pathname, setPathname] = useState<string>('');
  useEffect(() => {
    setPathname(window.location.pathname);
  }, []);
  const { user } = useAuth();
  const { clubInfo, mainTeamId } = useClub();
  const clubId = clubInfo.id || user?.clubId || null;

  const bookletHref = mainTeamId
    ? `/admin/teams/${mainTeamId}/booklet`
    : '/admin/teams';

  const transfersHref = mainTeamId
    ? `/admin/teams/${mainTeamId}/transfers`
    : '/admin/teams';

  console.log('[Sidebar] club id debug', {
    clubInfo,
    userClubId: user?.clubId,
    resolvedClubId: clubId,
  });

  const handleSignOut = async () => {
    try {
      await signOut(auth);
      window.location.href = '/';
    } catch (error) {
      console.error('Error signing out from sidebar', error);
    }
  };

  const TransfersIcon = ({ className }: { className?: string }) => {
    return (
      <ArrowLeftRight className={className} />
    );
  };

  type NavItem = { href: string; label: string; icon: LucideIcon | ((props: { className?: string }) => ReactElement); external?: boolean; disabled?: boolean; badge?: string };

  const navSections: Array<{ title: string; items: NavItem[] }> = [
    {
      title: 'よく使う機能',
      items: [
        { href: `/admin/competitions`, label: '大会管理', icon: Trophy },
        { href: `/admin/teams`, label: 'チーム登録', icon: Shield },
        { href: `/admin/matches`, label: '試合管理', icon: Calendar, badge: 'UPDATE' },
        { href: `/admin/friendly-matches`, label: '単発試合', icon: Calendar },
        { href: `/admin/players`, label: '選手管理', icon: Users },
        { href: `/admin/player-stats`, label: '選手成績', icon: BarChart, badge: 'NEW' },
      ],
    },
    {
      title: 'コンテンツ',
      items: [
        { href: `/admin/news`, label: 'ニュース管理', icon: Newspaper },
        { href: `/admin/tv`, label: 'TV管理', icon: Tv },
        { href: `/admin/club/info`, label: 'クラブ情報', icon: Settings },
        { href: `/admin/design`, label: 'デザイン', icon: LayoutGrid },
      ],
    },
    {
      title: '記録・分析',
      items: [
        { href: bookletHref, label: '選手名鑑', icon: BookOpen },
        { href: `/admin/dashboard`, label: 'ダッシュボード', icon: LayoutGrid, badge: 'UPDATE' },
        { href: `/admin/analysis`, label: '分析管理', icon: LineChart },
        { href: `/admin/club/history`, label: 'クラブ史', icon: History },
        { href: `/admin/club/history/trophies`, label: 'トロフィールーム', icon: Trophy },
        { href: transfersHref, label: '移籍管理', icon: TransfersIcon },
      ],
    },
    {
      title: 'アカウント',
      items: [
        { href: `/admin/plan`, label: 'プラン', icon: CreditCard },
        { href: 'https://docs.google.com/forms/d/e/1FAIpQLSeu1Yb6hQUtAwdHbrIlaxIL3F_mBgvhDy1KPdAqz728tERXMw/viewform', label: '問合せ', icon: Mail, external: true },
      ],
    },
  ];

  return (
    <aside className="h-screen w-64 overflow-y-auto bg-gray-800 p-4 flex flex-col">
      <h2 className="text-white text-xl font-bold mb-4">管理メニュー</h2>
      {clubId && (
        <Link
          href={`/${clubId}`}
          target="_blank"
          rel="noopener noreferrer"
          className="flex items-center gap-3 rounded-lg bg-blue-600 px-3 py-2 text-white transition-all hover:bg-blue-700 mb-2"
        >
          <Home className="h-4 w-4 flex-shrink-0" />
          <span className="truncate min-w-0">HP表示</span>
        </Link>
      )}
      <Link
        href="/admin"
        className={cn(
          'mb-4 flex items-center gap-3 rounded-lg px-3 py-2 text-gray-300 transition-all',
          'hover:bg-gray-700 hover:text-white',
          pathname === '/admin' && 'bg-gray-900 text-white'
        )}
      >
        <User className="h-4 w-4" />
        管理TOP
      </Link>
      <nav className="flex flex-col flex-1">
        {navSections.map((section, sectionIndex) => (
          <div key={section.title} className={cn(sectionIndex > 0 && 'mt-4 border-t border-gray-700 pt-4')}>
            <div className="mb-1 px-3 text-[11px] font-semibold tracking-wide text-gray-500">
              {section.title}
            </div>
            <div className="flex flex-col space-y-1">
              {section.items.map((item) => {
                const Icon = item.icon;
                const href = item.href;
                const isExternal = Boolean(item.external);
                const isDisabled = Boolean(item.disabled);

                const badge = item.badge ? (
                  <span className="shrink-0 rounded-sm bg-emerald-400 px-1 py-px text-[9px] font-bold leading-none text-white">
                    {item.badge}
                  </span>
                ) : null;

                return (
                  isExternal ? (
                    <a
                      key={item.label}
                      href={href}
                      target="_blank"
                      rel="noopener noreferrer"
                      className={cn(
                        'flex items-center gap-3 rounded-lg px-3 py-2 text-gray-300 transition-all',
                        'hover:bg-gray-700 hover:text-white'
                      )}
                    >
                      <Icon className="h-4 w-4" />
                      <span className="flex flex-1 items-center justify-between gap-2 min-w-0">
                        <span className="truncate">{item.label}</span>
                        {badge}
                      </span>
                    </a>
                  ) : isDisabled ? (
                    <div
                      key={item.label}
                      className={cn(
                        'flex items-center gap-3 rounded-lg px-3 py-2 text-gray-400 transition-all',
                        'opacity-60 cursor-not-allowed'
                      )}
                      aria-disabled="true"
                    >
                      <Icon className="h-4 w-4" />
                      <span className="flex flex-1 items-center justify-between gap-2 min-w-0">
                        <span className="truncate">{item.label}</span>
                        {badge}
                      </span>
                    </div>
                  ) : (
                    <Link
                      key={item.label}
                      href={href}
                      className={cn(
                        'flex items-center gap-3 rounded-lg px-3 py-2 text-gray-300 transition-all',
                        'hover:bg-gray-700 hover:text-white',
                        pathname.startsWith(item.href) && 'bg-gray-900 text-white'
                      )}
                    >
                      <Icon className="h-4 w-4" />
                      <span className="flex flex-1 items-center justify-between gap-2 min-w-0">
                        <span className="truncate">{item.label}</span>
                        {badge}
                      </span>
                    </Link>
                  )
                );
              })}
            </div>
          </div>
        ))}
      </nav>
      <div className="mt-4 border-t border-gray-700 pt-4">
        <button
          type="button"
          onClick={handleSignOut}
          className="w-full rounded-lg px-3 py-2 text-left text-sm text-gray-300 hover:bg-gray-700 hover:text-white transition-colors"
        >
          ログアウト
        </button>
      </div>
    </aside>
  );
}
