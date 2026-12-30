<script lang="ts">
	import { browser, dev } from '$app/environment';
	import { page } from '$app/state';
	import {
		Bot,
		LayoutDashboard,
		LogOut,
		MapPin,
		Moon,
		Package,
		Plus,
		RefreshCw,
		ScanLine,
		Settings,
		Sun
	} from '@lucide/svelte';
	import { onMount, type Component, type Snippet } from 'svelte';
	import type { LayoutData } from './$types';

	let { data, children }: { data: LayoutData; children: Snippet } = $props();

	type NavItem = { href: string; label: string; icon: Component; match: (path: string) => boolean };
	const nav: NavItem[] = $derived([
		{
			href: '/',
			label: 'Dashboard',
			icon: LayoutDashboard,
			match: (path) => path === '/'
		},
		{
			href: '/items',
			label: 'Inventory',
			icon: Package,
			match: (path) => path.startsWith('/items') || path.startsWith('/i/') || path.startsWith('/labels')
		},
		{
			href: '/scan',
			label: 'Scan',
			icon: ScanLine,
			match: (path) => path.startsWith('/scan')
		},
		...(data.aiEnabled
			? [
					{
						href: '/chat',
						label: 'AI Chat',
						icon: Bot,
						match: (path: string) => path.startsWith('/chat')
					}
				]
			: []),
		{
			href: '/locations',
			label: 'Locations',
			icon: MapPin,
			match: (path) => path.startsWith('/locations')
		},
		{
			href: '/settings',
			label: 'Settings',
			icon: Settings,
			match: (path) => path.startsWith('/settings')
		}
	]);

	let theme = $state<'dark' | 'light'>('dark');
	let updateReady = $state(false);
	let waitingWorker: ServiceWorker | null = null;

	onMount(() => {
		theme = document.documentElement.dataset.theme === 'light' ? 'light' : 'dark';

		if (!browser || dev || !('serviceWorker' in navigator)) return;
		let refreshing = false;
		navigator.serviceWorker.addEventListener('controllerchange', () => {
			if (refreshing) return;
			refreshing = true;
			location.reload();
		});
		navigator.serviceWorker
			.register('/sw.js')
			.then((registration) => {
				if (registration.waiting) {
					waitingWorker = registration.waiting;
					updateReady = true;
				}
				registration.addEventListener('updatefound', () => {
					const installing = registration.installing;
					if (!installing) return;
					installing.addEventListener('statechange', () => {
						if (installing.state === 'installed' && navigator.serviceWorker.controller) {
							waitingWorker = installing;
							updateReady = true;
						}
					});
				});
			})
			.catch(() => {
				// Service worker registration is an enhancement only.
			});
	});

	function toggleTheme() {
		const next = document.documentElement.dataset.theme === 'light' ? 'dark' : 'light';
		document.documentElement.dataset.theme = next;
		theme = next;
		document.cookie = `racktrack_theme=${next}; Path=/; Max-Age=31536000; SameSite=Lax`;
		const meta = document.querySelector('meta[name="theme-color"]');
		if (meta) meta.setAttribute('content', next === 'light' ? '#f2f6fa' : '#070c12');
	}

	function applyUpdate() {
		if (waitingWorker) waitingWorker.postMessage({ type: 'SKIP_WAITING' });
		else location.reload();
	}
</script>

{#if updateReady}
	<div class="no-print fixed inset-x-0 top-0 z-50 flex items-center justify-center gap-3 bg-accent px-4 py-2 text-sm font-semibold text-accent-fg">
		<RefreshCw size={15} aria-hidden="true" /> A new version is available.
		<button class="underline underline-offset-2" type="button" onclick={applyUpdate}>Reload</button>
	</div>
{/if}

<div class="app-shell min-h-screen lg:pl-[252px]">
	<aside class="no-print fixed inset-y-0 left-0 z-40 hidden w-[252px] flex-col border-r border-line bg-bg-elevated/85 backdrop-blur-xl lg:flex">
		<a href="/" class="flex items-center gap-3 px-6 py-6" aria-label="RackTrack dashboard">
			<img src="/icons/icon.svg" alt="" class="h-10 w-10 rounded-xl shadow-lg" />
			<div>
				<div class="font-display text-xl font-bold leading-none tracking-tight">RackTrack</div>
				<div class="mt-1 text-[11px] font-medium uppercase tracking-[0.18em] text-faint">
					Hardware inventory
				</div>
			</div>
		</a>

		<nav class="mt-2 flex-1 space-y-1 px-3" aria-label="Main navigation">
			{#each nav as item}
				{@const active = item.match(page.url.pathname)}
				<a
					href={item.href}
					class="flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-medium transition-colors {active
						? 'bg-accent/10 text-accent'
						: 'text-muted hover:bg-surface-2 hover:text-fg'}"
					aria-current={active ? 'page' : undefined}
				>
					<item.icon size={19} strokeWidth={active ? 2.3 : 1.9} aria-hidden="true" />
					{item.label}
					{#if item.href === '/items' && active}
						<span class="ml-auto h-1.5 w-1.5 rounded-full bg-accent"></span>
					{/if}
				</a>
			{/each}
		</nav>

		<div class="space-y-3 border-t border-line p-4">
			<a href="/items/new" class="btn btn-primary w-full">
				<Plus size={17} aria-hidden="true" /> Add item
			</a>
			<div class="flex items-center justify-between gap-2 rounded-xl bg-surface-2/60 px-3 py-2">
				<div class="min-w-0">
					<p class="text-[11px] uppercase tracking-wider text-faint">Signed in as</p>
					<p class="truncate text-sm font-semibold">{data.user?.username ?? 'admin'}</p>
				</div>
				<form method="POST" action="/logout">
					<button class="btn btn-ghost btn-icon" type="submit" title="Sign out" aria-label="Sign out">
						<LogOut size={17} aria-hidden="true" />
					</button>
				</form>
			</div>
		</div>
	</aside>

	<header class="no-print sticky top-0 z-30 flex h-16 items-center justify-between gap-3 border-b border-line bg-bg/80 px-4 backdrop-blur-xl sm:px-6 lg:px-8">
		<a href="/" class="flex items-center gap-2.5 lg:hidden" aria-label="RackTrack dashboard">
			<img src="/icons/icon.svg" alt="" class="h-8 w-8 rounded-lg" />
			<span class="font-display text-lg font-bold tracking-tight">RackTrack</span>
		</a>
		<div class="hidden items-center gap-2 text-sm text-faint lg:flex">
			<span class="inline-flex h-2 w-2 rounded-full bg-ok"></span>
			Private inventory · encrypted in transit
		</div>
		<div class="flex items-center gap-1.5">
			<button
				class="btn btn-ghost btn-icon"
				type="button"
				onclick={toggleTheme}
				aria-label={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
				title={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
			>
				{#if theme === 'dark'}<Sun size={18} aria-hidden="true" />{:else}<Moon size={18} aria-hidden="true" />{/if}
			</button>
			<a href="/items/new" class="btn btn-primary btn-sm lg:hidden">
				<Plus size={15} aria-hidden="true" /> Add
			</a>
		</div>
	</header>

	<main class="mx-auto w-full max-w-[1400px] px-4 pb-28 pt-6 sm:px-6 lg:px-8 lg:pb-12">
		{@render children()}
	</main>

	<nav class="no-print bottom-nav fixed inset-x-0 bottom-0 z-40 border-t border-line bg-bg-elevated/95 backdrop-blur-xl lg:hidden" aria-label="Mobile navigation">
		<div
			class="mx-auto grid h-16 max-w-lg {data.aiEnabled ? 'grid-cols-6' : 'grid-cols-5'} items-center px-1 sm:px-2"
		>
			{#each nav as item}
				{@const active = item.match(page.url.pathname)}
				{#if item.href === '/scan' || item.href === '/chat'}
					<a
						href={item.href}
						class="flex min-w-0 flex-col items-center justify-center gap-0.5"
						aria-label={item.href === '/scan' ? 'Scan code' : 'AI Chat'}
						aria-current={active ? 'page' : undefined}
					>
						<span class="nav-raised -mt-6 flex h-13 w-13 items-center justify-center rounded-2xl bg-accent text-accent-fg shadow-lg shadow-accent/25">
							<item.icon size={24} aria-hidden="true" />
						</span>
						<span class="nav-label whitespace-nowrap text-[10px] font-semibold text-accent">{item.label}</span>
					</a>
				{:else}
					<a
						href={item.href}
						class="flex min-w-0 flex-col items-center justify-center gap-1 py-1 text-center text-[10px] font-medium {active
							? 'text-accent'
							: 'text-faint'}"
						aria-current={active ? 'page' : undefined}
					>
						<item.icon size={20} strokeWidth={active ? 2.3 : 1.9} aria-hidden="true" />
						<span class="nav-label whitespace-nowrap">{item.label}</span>
					</a>
				{/if}
			{/each}
		</div>
	</nav>
</div>

<style>
	.bottom-nav {
		padding-bottom: env(safe-area-inset-bottom);
	}

	@media (max-width: 359px) {
		.bottom-nav .nav-raised {
			width: 3rem;
			height: 3rem;
		}
		.bottom-nav .nav-label {
			font-size: 0.5625rem;
		}
	}

	@media print {
		.no-print {
			display: none !important;
		}
	}
</style>
