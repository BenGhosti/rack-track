<script lang="ts">
	import {
		ChevronLeft,
		ChevronRight,
		Download,
		ListFilter,
		Package,
		Plus,
		Printer,
		Search,
		X
	} from '@lucide/svelte';
	import ItemThumb from '$lib/components/ItemThumb.svelte';
	import StatusBadge from '$lib/components/StatusBadge.svelte';
	import { ITEM_SORT_LABELS, ITEM_SORTS, ITEM_STATUSES, STATUS_LABELS } from '$lib/constants';
	import { formatDateTime } from '$lib/format';
	import { formatItemId } from '$lib/scan-utils';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	const filters = $derived(data.filters);
	const result = $derived(data.result);

	const hasFilters = $derived(
		Boolean(
			filters.q ||
				filters.status ||
				filters.categoryId ||
				filters.usageLocationId ||
				filters.storageLocationId
		)
	);

	function buildQuery(overrides: Record<string, string | number | undefined> = {}): string {
		const params = new URLSearchParams();
		const entries: Record<string, string | number | undefined> = {
			q: filters.q,
			status: filters.status,
			category: filters.categoryId,
			usage: filters.usageLocationId,
			storage: filters.storageLocationId,
			sort: filters.sort !== 'updated' ? filters.sort : undefined,
			page: filters.page > 1 ? filters.page : undefined,
			...overrides
		};
		for (const [key, value] of Object.entries(entries)) {
			if (value === undefined || value === null || value === '') continue;
			params.set(key, String(value));
		}
		return params.toString();
	}

	function pageHref(page: number): string {
		const query = buildQuery({ page: page > 1 ? page : undefined });
		return query ? `/items?${query}` : '/items';
	}

	function exportCsvHref(): string {
		const query = buildQuery({ page: undefined });
		return query ? `/api/export?format=csv&${query}` : '/api/export?format=csv';
	}
</script>

<svelte:head>
	<title>Inventory · RackTrack</title>
</svelte:head>

<div class="space-y-5">
	<div class="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
		<div>
			<p class="mono text-xs font-semibold uppercase tracking-[0.2em] text-accent">Hardware</p>
			<h1 class="page-title mt-1">Inventory</h1>
			<p class="page-subtitle mt-1">
				{result.total}
				{result.total === 1 ? 'item' : 'items'}{hasFilters ? ' match your filters' : ' in total'}
			</p>
		</div>
		<div class="flex flex-wrap gap-2">
			<a href={exportCsvHref()} class="btn btn-secondary" download>
				<Download size={16} aria-hidden="true" /> Export CSV
			</a>
			<a href="/items/new" class="btn btn-primary">
				<Plus size={17} aria-hidden="true" /> Add item
			</a>
		</div>
	</div>

	<form action="/items" method="GET" class="card space-y-3 p-4 sm:p-5">
		<div class="flex flex-col gap-2 sm:flex-row">
			<div class="relative min-w-0 flex-1">
				<Search size={17} class="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-faint" aria-hidden="true" />
				<label class="sr-only" for="filter-q">Search</label>
				<input
					id="filter-q"
					name="q"
					class="input pl-10"
					value={filters.q}
					placeholder="Search name, model, serial, barcode, notes, location…"
					autocomplete="off"
				/>
			</div>
			<div class="flex gap-2">
				<button class="btn btn-primary flex-1 sm:flex-none" type="submit">
					<Search size={16} aria-hidden="true" /> Search
				</button>
				{#if hasFilters || filters.sort !== 'updated'}
					<a href="/items" class="btn btn-ghost" title="Clear all filters">
						<X size={16} aria-hidden="true" /> Clear
					</a>
				{/if}
			</div>
		</div>

		<div class="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-5">
			<div>
				<label class="sr-only" for="filter-status">Status</label>
				<select
					id="filter-status"
					name="status"
					class="select input-sm"
					value={filters.status}
					onchange={(event) => event.currentTarget.form?.requestSubmit()}
				>
					<option value="">All statuses</option>
					{#each ITEM_STATUSES as status}
						<option value={status}>{STATUS_LABELS[status]}</option>
					{/each}
				</select>
			</div>
			<div>
				<label class="sr-only" for="filter-category">Category</label>
				<select
					id="filter-category"
					name="category"
					class="select input-sm"
					value={filters.categoryId}
					onchange={(event) => event.currentTarget.form?.requestSubmit()}
				>
					<option value="">All categories</option>
					{#each data.categories as category}
						<option value={category.id}>{category.name}</option>
					{/each}
				</select>
			</div>
			<div>
				<label class="sr-only" for="filter-usage">Usage location</label>
				<select
					id="filter-usage"
					name="usage"
					class="select input-sm"
					value={filters.usageLocationId}
					onchange={(event) => event.currentTarget.form?.requestSubmit()}
				>
					<option value="">Any usage location</option>
					{#each data.locations as location}
						<option value={location.id}>{location.label}</option>
					{/each}
				</select>
			</div>
			<div>
				<label class="sr-only" for="filter-storage">Storage location</label>
				<select
					id="filter-storage"
					name="storage"
					class="select input-sm"
					value={filters.storageLocationId}
					onchange={(event) => event.currentTarget.form?.requestSubmit()}
				>
					<option value="">Any storage location</option>
					{#each data.locations as location}
						<option value={location.id}>{location.label}</option>
					{/each}
				</select>
			</div>
			<div>
				<label class="sr-only" for="filter-sort">Sort</label>
				<select
					id="filter-sort"
					name="sort"
					class="select input-sm"
					value={filters.sort}
					onchange={(event) => event.currentTarget.form?.requestSubmit()}
				>
					{#each ITEM_SORTS as sort}
						<option value={sort}>{ITEM_SORT_LABELS[sort]}</option>
					{/each}
				</select>
			</div>
		</div>
	</form>

	{#if result.items.length === 0}
		<div class="card flex flex-col items-center px-6 py-14 text-center">
			<div class="flex h-14 w-14 items-center justify-center rounded-2xl bg-surface-2 text-accent">
				{#if hasFilters}<ListFilter size={26} aria-hidden="true" />{:else}<Package size={26} aria-hidden="true" />{/if}
			</div>
			<h2 class="font-display mt-4 text-lg font-semibold">
				{hasFilters ? 'No items match these filters' : 'No items yet'}
			</h2>
			<p class="mt-1 max-w-md text-sm text-muted">
				{hasFilters
					? 'Try a different search term or clear the filters to see everything.'
					: 'Add your first piece of hardware to get started.'}
			</p>
			{#if hasFilters}
				<a href="/items" class="btn btn-secondary mt-5"><X size={15} aria-hidden="true" /> Clear filters</a>
			{:else}
				<a href="/items/new" class="btn btn-primary mt-5"><Plus size={16} aria-hidden="true" /> Add item</a>
			{/if}
		</div>
	{:else}
		<form method="GET" action="/labels/print" class="space-y-4">
			<div class="flex flex-wrap items-center justify-between gap-3">
				<p class="text-sm text-muted">
					Select items to print QR labels, or open an item for details.
				</p>
				<button class="btn btn-secondary btn-sm" type="submit">
					<Printer size={15} aria-hidden="true" /> Print labels for selected
				</button>
			</div>

			<div class="card hidden overflow-hidden lg:block">
				<div class="overflow-x-auto">
					<table class="table-base">
						<thead>
							<tr>
								<th class="w-10"><span class="sr-only">Select</span></th>
								<th>Item</th>
								<th>Category</th>
								<th>Status</th>
								<th class="w-16 text-right">Qty</th>
								<th>Usage location</th>
								<th>Storage location</th>
								<th>Updated</th>
							</tr>
						</thead>
						<tbody>
							{#each result.items as item (item.id)}
								<tr>
									<td>
										<input
											type="checkbox"
											name="ids"
											value={item.id}
											class="h-4 w-4 accent-[var(--accent)]"
											aria-label={`Select ${item.name} for label printing`}
										/>
									</td>
									<td>
										<a href={`/items/${item.id}`} class="group flex items-center gap-3">
											<ItemThumb imageId={item.coverImageId} name={item.name} className="h-11 w-11" />
											<span class="min-w-0">
												<span class="block truncate font-semibold group-hover:text-accent">{item.name}</span>
												<span class="mono block text-[11px] text-faint">
													{#if item.manufacturer || item.model}
														{item.manufacturer}{item.manufacturer && item.model ? ' · ' : ''}{item.model}
													{:else}
														{formatItemId(item.id)}
													{/if}
												</span>
											</span>
										</a>
									</td>
									<td class="text-muted">{item.categoryName}</td>
									<td><StatusBadge status={item.status} /></td>
									<td class="text-right tabular-nums text-muted">{item.quantity}</td>
									<td class="max-w-[200px] text-muted">
										{#if item.usagePath}
											<span class="line-clamp-2">{item.usagePath}</span>
										{:else}
											<span class="text-faint">—</span>
										{/if}
									</td>
									<td class="max-w-[200px] text-muted">
										{#if item.storagePath}
											<span class="line-clamp-2">{item.storagePath}</span>
										{:else}
											<span class="text-faint">—</span>
										{/if}
									</td>
									<td class="whitespace-nowrap text-xs text-faint">{formatDateTime(item.updatedAt)}</td>
								</tr>
							{/each}
						</tbody>
					</table>
				</div>
			</div>

			<div class="grid gap-3 sm:grid-cols-2 lg:hidden">
				{#each result.items as item (item.id)}
					<div class="card flex gap-3 p-3.5">
						<div class="flex flex-col items-center gap-2 pt-1">
							<input
								type="checkbox"
								name="ids"
								value={item.id}
								class="h-4 w-4 accent-[var(--accent)]"
								aria-label={`Select ${item.name} for label printing`}
							/>
						</div>
						<ItemThumb imageId={item.coverImageId} name={item.name} className="h-16 w-16" />
						<a href={`/items/${item.id}`} class="min-w-0 flex-1">
							<div class="flex flex-wrap items-start justify-between gap-2">
								<span class="font-semibold leading-snug">{item.name}</span>
								<StatusBadge status={item.status} />
							</div>
							<p class="mt-1 text-xs text-muted">{item.categoryName} · Qty {item.quantity}</p>
							<div class="mt-2 space-y-1 text-xs">
								{#if item.usagePath}
									<p class="text-muted"><span class="text-faint">In use:</span> {item.usagePath}</p>
								{/if}
								{#if item.storagePath}
									<p class="text-muted"><span class="text-faint">Stored:</span> {item.storagePath}</p>
								{/if}
							</div>
						</a>
					</div>
				{/each}
			</div>
		</form>

		{#if result.pageCount > 1}
			<nav class="flex items-center justify-between gap-3" aria-label="Pagination">
				<p class="text-xs text-faint">
					Page {result.page} of {result.pageCount} · {result.total} items
				</p>
				<div class="flex items-center gap-2">
					{#if result.page > 1}
						<a href={pageHref(result.page - 1)} class="btn btn-secondary btn-sm">
							<ChevronLeft size={15} aria-hidden="true" /> Previous
						</a>
					{:else}
						<span class="btn btn-secondary btn-sm pointer-events-none opacity-40">
							<ChevronLeft size={15} aria-hidden="true" /> Previous
						</span>
					{/if}
					{#if result.page < result.pageCount}
						<a href={pageHref(result.page + 1)} class="btn btn-secondary btn-sm">
							Next <ChevronRight size={15} aria-hidden="true" />
						</a>
					{:else}
						<span class="btn btn-secondary btn-sm pointer-events-none opacity-40">
							Next <ChevronRight size={15} aria-hidden="true" />
						</span>
					{/if}
				</div>
			</nav>
		{/if}
	{/if}
</div>
