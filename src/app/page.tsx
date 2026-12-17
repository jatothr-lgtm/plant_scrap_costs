// Per-user data behind auth: never prerender this route.

import { redirect } from 'next/navigation';
export default function Home() { redirect('/dashboard'); }
export const instant = false;
