<script lang="ts">
	import { goto } from '$app/navigation';
	import {
		ArrowRight,
		CircleExclamationPoint,
		LoaderCircle,
		Plus,
		RefreshCw,
		ScanLine
	} from '@lucide/svelte';
	import ItemThumb from '$lib/components/ItemThumb.svelte';
	import ScannerPanel from '$lib/components/ScannerPanel.svelte';
	import StatusBadge from '$lib/components/StatusBadge.svelte';
	import type { ItemStatus } from '$lib/constants';

	interface ScanMatch {
		id: string;
		name: string;
		status: ItemStatus;
		categoryName: string;
		usagePath: string;
		storagePath: string;
		coverImageId: string | null;
	}
	interface ScanResult {
		code: string;
		matches: ScanMatch[];
		canCreateWithBarcode: boolean;
	}

	let scanKey = $state(0);
	let result = $state<ScanResult | null>(null);
	let busy = $state(false);
	let error = $state('');
	let lastCode = $state('');

	function resetScanner() {
		result = null;
		error = '';
		busy = false;
		scanKey += 1;
	}

	async function handleDetected(text: string) {
		lastCode = text;
		busy = true;
		error = '';
		result = null;
		try {
			const response = await fetch(`/api/scan?code=${encodeURIComponent(text)}`, {
				headers: { accept: 'application/json' }
			});
			if (response.status === 401) {
				window.location.href = `/login?next=${encodeURIComponent('/scan')}`;
				return;
			}
			const data = await response.json().catch(() => ({ error: 'Unexpected server response.' }));
			if (!response.ok) throw new Error(data.error ?? 'Lookup failed.');
			const scanResult = data as ScanResult;
			if (scanResult.matches.length === 1) {
				await goto(`/items/${scanResult.matches[0].id}`);
				return;
			}
			result = scanResult;
		} catch (e) {
			error = e instanceof Error ? e.message : 'Lookup failed. Please try again.';
		} finally {
			busy = false;
		}
	}
</script>

<svelte:head>
	<title>Scan · RackTrack</title>
</svelte:head>

<div class="mx-auto max-w-2xl space-y-5">
	<div>
		<p class="mono text-xs font-semibold uppercase tracking-[0.2em] text-accent">Lookup</p>
		<h1 class="page-title mt-1">Scan code</h1>
		<p class="page-subtitle mt-1">
			Scan a barcode, a printed RackTrack QR label, or enter a code manually. If nothing matches,
			you can create an item with the scanned barcode right away.
		</p>
	</div>

	{#if error}
		<div class="alert alert-error" role="alert">
			<CircleExclamationPoint size={16} aria-hidden="true" /> {error}
		</div>
	{/if}

	{#if busy}
		<div class="card flex items-center gap-3 p-5 text-sm text-muted" role="status">
			<LoaderCircle class="animate-spin text-accent" size={20} aria-hidden="true" />
			Looking up “<span class="mono break-all text-fg">{lastCode}</span>”…
		</div>
	{/if}

	{#if result && !busy}
		<section class="card p-5 sm:p-6">
			<div class="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-faint">
				<ScanLine size={15} aria-hidden="true" /> Scanned code
			</div>
			<p class="mono mt-1.5 break-all text-sm">{result.code}</p>

			{#if result.matches.length === 0}
				<div class="mt-5 rounded-xl border border-dashed border-line-strong bg-surface-2/30 p-5 text-center">
					<h2 class="font-display text-lg font-semibold">No matching item</h2>
					{#if result.canCreateWithBarcode}
						<p class="mx-auto mt-1 max-w-md text-sm text-muted">
							This barcode is not in your inventory yet. Create a new item and keep this code as
							its barcode.
						</p>
						<a href={`/items/new?barcode=${encodeURIComponent(result.code)}`} class="btn btn-primary mt-4">
							<Plus size={16} aria-hidden="true" /> Create item with this barcode
						</a>
					{:else}
						<p class="mx-auto mt-1 max-w-md text-sm text-muted">
							This looks like a RackTrack label URL, but no item with this ID exists. It may
							have been deleted.
						</p>
					{/if}
				</div>
			{:else}
				<h2 class="font-display mt-5 text-base font-semibold">
					{result.matches.length} items share this barcode
				</h2>
				<ul class="mt-3 divide-y divide-line/70 overflow-hidden rounded-xl border border-line">
					{#each result.matches as match (match.id)}
						<li>
							<a href={`/items/${match.id}`} class="flex items-center gap-3 px-3.5 py-3 transition-colors hover:bg-surface-2/50">
								<ItemThumb imageId={match.coverImageId} name={match.name} className="h-11 w-11" />
								<span class="min-w-0 flex-1">
									<span class="flex flex-wrap items-center gap-2">
										<span class="truncate text-sm font-semibold">{match.name}</span>
										<StatusBadge status={match.status} />
									</span>
									<span class="mt-0.5 block truncate text-xs text-muted">
										{match.categoryName}{match.usagePath ? ` · In use: ${match.usagePath}` : ''}{match.storagePath
											? ` · Stored: ${match.storagePath}`
											: ''}
									</span>
								</span>
								<ArrowRight size={16} class="shrink-0 text-faint" aria-hidden="true" />
							</a>
						</li>
					{/each}
				</ul>
			{/if}

			<button class="btn btn-primary mt-5" type="button" onclick={resetScanner}>
				<RefreshCw size={15} aria-hidden="true" /> Scan again
			</button>
		</section>
	{:else if !busy}
		<section class="card p-4 sm:p-5">
			{#key scanKey}
				<ScannerPanel onDetected={(text) => void handleDetected(text)} />
			{/key}
		</section>
	{/if}
</div>
