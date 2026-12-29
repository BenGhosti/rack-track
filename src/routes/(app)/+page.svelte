<script lang="ts">
	import {
		ArrowRight,
		Boxes,
		CircleExclamationPoint,
		MapPin,
		Plus,
		ScanLine,
		Search,
		TriangleExclamationPoint
	} from '@lucide/svelte';
	import ItemThumb from '$lib/components/ItemThumb.svelte';
	import StatusBadge from '$lib/components/StatusBadge.svelte';
	import { formatDateTime, pluralize } from '$lib/format';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
	const dashboard = $derived(data.dashboard);

	const stats = $derived([
		{
			label: 'Total items',
			value: dashboard.total,
			href: '/items',
			icon: Boxes,
			valueClass: 'text-fg',
			barClass: 'bg-line-strong'
		},
		{
			label: 'In Use',
			value: dashboard.counts.in_use,
			href: '/items?status=in_use',
			icon: ArrowRight,
			valueClass: 'text-accent',
			barClass: 'bg-accent'
		},
		{
			label: 'Stored',
			value: dashboard.counts.stored,
			href: '/items?status=stored',
			icon: MapPin,
			valueClass: 'text-info',
			barClass: 'bg-info'
		},
		{
			label: 'Defective',
			value: dashboard.counts.defective,
			href: '/items?status=defective',
			icon: TriangleExclamationPoint,
			valueClass: 'text-warn',
			barClass: 'bg-warn'
		},
		{
			label: 'Retired',
			value: dashboard.counts.retired,
			href: '/items?status=retired',
			icon: CircleExclamationPoint,
			valueClass: 'text-faint',
			barClass: 'bg-faint'
		}
	]);
</script>

<svelte:head>
	<title>Dashboard · RackTrack</title>
</svelte:head>

<div class="space-y-6">
	<div class="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
		<div>
			<p class="mono text-xs font-semibold uppercase tracking-[0.2em] text-accent">Overview</p>
			<h1 class="page-title mt-1">Dashboard</h1>
			<p class="page-subtitle mt-1">What you own, where it is in use, and where it is stored.</p>
		</div>
		<div class="flex flex-wrap gap-2">
			<a href="/scan" class="btn btn-secondary">
				<ScanLine size={17} aria-hidden="true" /> Scan
			</a>
			<a href="/items/new" class="btn btn-primary">
				<Plus size={17} aria-hidden="true" /> Add item
			</a>
		</div>
	</div>

	<form action="/items" method="GET" class="card flex items-center gap-2 p-2.5" role="search">
		<Search size={18} class="ml-2 shrink-0 text-faint" aria-hidden="true" />
		<label class="sr-only" for="dashboard-search">Search inventory</label>
		<input
			id="dashboard-search"
			name="q"
			class="min-w-0 flex-1 bg-transparent px-1 py-2 text-[15px] text-fg outline-none placeholder:text-faint"
			placeholder="Search name, manufacturer, serial number, barcode, notes…"
			autocomplete="off"
		/>
		<button class="btn btn-primary btn-sm" type="submit">Search</button>
	</form>

	<div class="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
		{#each stats as stat}
			<a
				href={stat.href}
				class="card group relative overflow-hidden p-4 transition-transform hover:-translate-y-0.5 sm:p-5"
			>
				<div class="flex items-center justify-between gap-2">
					<span class="text-xs font-semibold uppercase tracking-wider text-faint">{stat.label}</span>
					<stat.icon size={16} class="text-faint transition-colors group-hover:text-accent" aria-hidden="true" />
				</div>
				<div class="font-display mt-3 text-3xl font-bold {stat.valueClass}">{stat.value}</div>
				<span class="absolute inset-x-0 bottom-0 h-0.5 {stat.barClass} opacity-70"></span>
			</a>
		{/each}
	</div>

	<div class="grid gap-5 lg:grid-cols-[1.7fr_1fr]">
		<section class="card overflow-hidden">
			<div class="flex items-center justify-between gap-3 border-b border-line px-5 py-4">
				<div>
					<h2 class="section-title">Recently updated</h2>
					<p class="text-xs text-faint">Latest changes across your inventory</p>
				</div>
				<a href="/items" class="btn btn-ghost btn-sm">
					View all <ArrowRight size={14} aria-hidden="true" />
				</a>
			</div>

			{#if dashboard.recent.length === 0}
				<div class="flex flex-col items-center px-6 py-12 text-center">
					<div class="flex h-14 w-14 items-center justify-center rounded-2xl bg-surface-2 text-accent">
						<Boxes size={26} aria-hidden="true" />
					</div>
					<h3 class="font-display mt-4 text-lg font-semibold">Your inventory is empty</h3>
					<p class="mt-1 max-w-sm text-sm text-muted">
						Add your first piece of hardware — name, category, status, locations and an optional
						photo are enough to get started.
					</p>
					<a href="/items/new" class="btn btn-primary mt-5">
						<Plus size={16} aria-hidden="true" /> Add your first item
					</a>
				</div>
			{:else}
				<ul class="divide-y divide-line/70">
					{#each dashboard.recent as item (item.id)}
						<li>
							<a href={`/items/${item.id}`} class="flex items-center gap-3.5 px-4 py-3.5 transition-colors hover:bg-surface-2/50 sm:px-5">
								<ItemThumb imageId={item.coverImageId} name={item.name} className="h-12 w-12" />
								<div class="min-w-0 flex-1">
									<div class="flex flex-wrap items-center gap-x-2 gap-y-1">
										<span class="truncate font-semibold">{item.name}</span>
										<StatusBadge status={item.status} />
									</div>
									<p class="mt-0.5 truncate text-xs text-muted">
										{item.categoryName}
										{#if item.usagePath} · In use: {item.usagePath}{/if}
										{#if item.storagePath} · Stored: {item.storagePath}{/if}
									</p>
								</div>
								<div class="hidden shrink-0 text-right text-[11px] text-faint sm:block">
									{formatDateTime(item.updatedAt)}
								</div>
							</a>
						</li>
					{/each}
				</ul>
			{/if}
		</section>

		<div class="space-y-5">
			<section class="card p-5">
				<h2 class="section-title">Quick actions</h2>
				<div class="mt-4 space-y-2">
					<a href="/items/new" class="flex items-center gap-3 rounded-xl border border-line bg-surface-2/40 px-3.5 py-3 transition-colors hover:border-accent/50 hover:bg-surface-2">
						<span class="flex h-9 w-9 items-center justify-center rounded-lg bg-accent/10 text-accent">
							<Plus size={18} aria-hidden="true" />
						</span>
						<span class="min-w-0 flex-1">
							<span class="block text-sm font-semibold">Add hardware</span>
							<span class="block text-xs text-faint">Create a new inventory item</span>
						</span>
						<ArrowRight size={15} class="text-faint" aria-hidden="true" />
					</a>
					<a href="/scan" class="flex items-center gap-3 rounded-xl border border-line bg-surface-2/40 px-3.5 py-3 transition-colors hover:border-accent/50 hover:bg-surface-2">
						<span class="flex h-9 w-9 items-center justify-center rounded-lg bg-info/10 text-info">
							<ScanLine size={18} aria-hidden="true" />
						</span>
						<span class="min-w-0 flex-1">
							<span class="block text-sm font-semibold">Scan a code</span>
							<span class="block text-xs text-faint">Find an item by barcode or QR label</span>
						</span>
						<ArrowRight size={15} class="text-faint" aria-hidden="true" />
					</a>
					<a href="/locations" class="flex items-center gap-3 rounded-xl border border-line bg-surface-2/40 px-3.5 py-3 transition-colors hover:border-accent/50 hover:bg-surface-2">
						<span class="flex h-9 w-9 items-center justify-center rounded-lg bg-warn/10 text-warn">
							<MapPin size={18} aria-hidden="true" />
						</span>
						<span class="min-w-0 flex-1">
							<span class="block text-sm font-semibold">Manage locations</span>
							<span class="block text-xs text-faint">
								{pluralize(dashboard.locationCount, 'location')} configured
							</span>
						</span>
						<ArrowRight size={15} class="text-faint" aria-hidden="true" />
					</a>
				</div>
			</section>

			<section class="card p-5">
				<h2 class="section-title">Inventory at a glance</h2>
				<dl class="mt-4 space-y-3 text-sm">
					<div class="flex items-center justify-between gap-3">
						<dt class="text-muted">Total units</dt>
						<dd class="font-semibold">{dashboard.totalQuantity}</dd>
					</div>
					<div class="flex items-center justify-between gap-3">
						<dt class="text-muted">Categories in use</dt>
						<dd class="font-semibold">{dashboard.categoryCount}</dd>
					</div>
					<div class="flex items-center justify-between gap-3">
						<dt class="text-muted">Locations</dt>
						<dd class="font-semibold">{dashboard.locationCount}</dd>
					</div>
					<div class="flex items-center justify-between gap-3">
						<dt class="text-muted">Items with photos</dt>
						<dd class="font-semibold">{dashboard.itemsWithPhotos}</dd>
					</div>
				</dl>
				<p class="mt-4 border-t border-line pt-4 text-xs leading-relaxed text-faint">
					Tip: Print QR labels from the inventory list to make cables and unlabeled parts
					scannable.
				</p>
			</section>
		</div>
	</div>
</div>
