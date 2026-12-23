'use client';

import type { UserView } from '@interject/contracts';
import { GearSix, SignOut, UserCircle, VideoCamera } from '@phosphor-icons/react';
import Link from 'next/link';
import { api } from '@/lib/api';
import { leave } from '@/lib/use-load';
import { Avatar } from '../ui/Avatar';
import { Brand } from '../ui/Brand';
import { Menu } from '../ui/Menu';
import { Pebble } from '../ui/Pebble';

export function AppBar({ user }: { user: UserView | null }) {
  return (
    <header className="bar">
      <Brand />
      {user && (
        <nav className="row" aria-label="Main">
          <Link href="/settings/assistant" className="btn assistant-link">
            <Pebble size={30} />
            {user.assistant.name}
          </Link>
          <Menu label="Your account" className="avatar-btn" button={<Avatar name={user.name} photo={user.photo} />}>
            <p className="menu-title">
              {user.name}
              <small>{user.email}</small>
            </p>
            <hr />
            <Link href="/meetings">
              <VideoCamera size={18} /> Meetings
            </Link>
            <Link href="/settings/profile">
              <UserCircle size={18} /> Profile
            </Link>
            <Link href="/settings">
              <GearSix size={18} /> Settings
            </Link>
            <button type="button" onClick={() => api.logout().finally(() => leave('/'))}>
              <SignOut size={18} /> Sign out
            </button>
          </Menu>
        </nav>
      )}
    </header>
  );
}
