<script lang="ts">
	import {
		ArrowLeft,
		Camera,
		Check,
		CircleCheck,
		CircleExclamationPoint,
		CornerDownRight,
		Image as ImageIcon,
		ImagePlus,
		MapPin,
		Pencil,
		Plus,
		Printer,
		Star,
		Trash
	} from '@lucide/svelte';
	import ItemThumb from '$lib/components/ItemThumb.svelte';
	import StatusBadge from '$lib/components/StatusBadge.svelte';
	import { MAX_IMAGES_PER_ITEM, STATUS_LABELS } from '$lib/constants';
	import { formatDateTime, pluralize } from '$lib/format';
	import { formatItemId } from '$lib/scan-utils';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();
	const item = $derived(data.item);

	function confirmDelete(event: SubmitEvent) {
		if (!window.confirm(`Delete "${item.name}" and all its photos? This cannot be undone.`)) {
			event.preventDefault();
		}
	}
</script>

<svelte:head>
	<title>{item.name} · RackTrack</title>
</svelte:head>

<div class="space-y-5">
	<div>
		<a href="/items" class="mb-3 inline-flex items-center gap-1.5 text-sm text-muted transition-colors hover:text-fg">
			<ArrowLeft size={15} aria-hidden="true" /> Back to inventory
		</a>
		<div class="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
			<div class="min-w-0">
				<div class="flex flex-wrap items-center gap-2.5">
					<h1 class="page-title break-words">{item.name}</h1>
					<StatusBadge status={item.status} />
				</div>
				<p class="mono mt-1.5 text-xs text-faint">
					{formatItemId(item.id)} · {item.categoryName}
				</p>
			</div>
			<div class="flex flex-wrap gap-2">
				<a href={`/items/${item.id}/edit`} class="btn btn-secondary">
					<Pencil size={15} aria-hidden="true" /> Edit
				</a>
				<a href={`/labels/print?ids=${item.id}`} class="btn btn-secondary">
					<Printer size={15} aria-hidden="true" /> Print label
				</a>
				<form method="POST" action="?/delete" onsubmit={confirmDelete}>
					<button class="btn btn-danger" type="submit">
						<Trash size={15} aria-hidden="true" /> Delete
					</button>
				</form>
			</div>
		</div>
	</div>

	{#if data.notice}
		<div class="alert alert-success" role="status">
			<CircleCheck size={16} aria-hidden="true" /> {data.notice}
		</div>
	{/if}
	{#if data.photoError}
		<div class="alert alert-warn" role="alert">
			<CircleExclamationPoint size={16} aria-hidden="true" /> {data.photoError}
		</div>
	{/if}
	{#if form?.error}
		<div class="alert alert-error" role="alert">
			<CircleExclamationPoint size={16} aria-hidden="true" /> {form.error}
		</div>
	{/if}

	<div class="grid gap-5 lg:grid-cols-[1.55fr_1fr]">
		<div class="space-y-5">
			<section class="card p-5 sm:p-6">
				<div class="flex items-center justify-between gap-3">
					<h2 class="section-title flex items-center gap-2">
						<ImageIcon size={18} class="text-accent" aria-hidden="true" /> Photos
					</h2>
					<span class="text-xs text-faint">{item.images.length} / {MAX_IMAGES_PER_ITEM}</span>
				</div>

				{#if item.images.length === 0}
					<div class="mt-4 flex flex-col items-center rounded-xl border border-dashed border-line-strong bg-surface-2/30 px-5 py-8 text-center">
						<div class="flex h-12 w-12 items-center justify-center rounded-2xl bg-surface-2 text-faint">
							<ImagePlus size={22} aria-hidden="true" />
						</div>
						<p class="mt-3 text-sm font-medium">No photos yet</p>
						<p class="mt-1 max-w-sm text-xs text-muted">
							Photos make it much easier to recognize hardware later. JPEG, PNG, WebP or HEIC, up
							to 12 MB each.
						</p>
					</div>
				{:else}
					<div class="mt-4 grid gap-3 sm:grid-cols-2">
						{#each item.images as image (image.id)}
							<figure class="group overflow-hidden rounded-xl border border-line bg-bg-elevated">
								<a href={`/api/images/${image.id}?variant=full`} target="_blank" rel="noopener" class="block">
									<img
										src={`/api/images/${image.id}?variant=thumb`}
										alt={`${item.name} photo`}
										class="aspect-[4/3] w-full object-cover"
										loading="lazy"
									/>
								</a>
								<figcaption class="flex items-center justify-between gap-2 border-t border-line px-2.5 py-2">
									<span class="flex items-center gap-1.5 text-xs">
										{#if image.isCover}
											<span class="badge badge-in_use">Cover</span>
										{:else}
											<form method="POST" action="?/setCover">
												<input type="hidden" name="imageId" value={image.id} />
												<button class="btn btn-ghost btn-sm" type="submit" title="Use as cover">
													<Star size={13} aria-hidden="true" /> Set cover
												</button>
											</form>
										{/if}
									</span>
									<form method="POST" action="?/deleteImage">
										<input type="hidden" name="imageId" value={image.id} />
										<button class="btn btn-ghost btn-sm text-danger" type="submit" aria-label="Delete photo">
											<Trash size={14} aria-hidden="true" />
										</button>
									</form>
								</figcaption>
							</figure>
						{/each}
					</div>
				{/if}

				{#if item.images.length < MAX_IMAGES_PER_ITEM}
					<div class="mt-4 grid gap-3 border-t border-line pt-4 sm:grid-cols-2">
						<form method="POST" action="?/upload" enctype="multipart/form-data" class="space-y-2">
							<label class="label" for="upload-photos">Add from device</label>
							<input
								id="upload-photos"
								class="input input-sm"
								type="file"
								name="photos"
								accept="image/jpeg,image/png,image/webp,image/heic,image/heif,image/*"
								multiple
								required
							/>
							<button class="btn btn-secondary btn-sm" type="submit">
								<ImagePlus size={14} aria-hidden="true" /> Upload selected
							</button>
						</form>
						<form method="POST" action="?/upload" enctype="multipart/form-data" class="space-y-2">
							<span class="label">Take a photo (mobile)</span>
							<input
								class="input input-sm"
								type="file"
								name="photos"
								accept="image/*"
								capture="environment"
								aria-label="Take a photo with the camera"
								required
							/>
							<button class="btn btn-secondary btn-sm" type="submit">
								<Camera size={14} aria-hidden="true" /> Upload photo
							</button>
						</form>
					</div>
					<p class="hint">
						The first photo automatically becomes the cover image. Uploads are re-encoded and
						stripped of metadata (including GPS).
					</p>
				{/if}
			</section>

			<section class="card p-5 sm:p-6">
				<h2 class="section-title">Details</h2>
				<dl class="mt-4 grid gap-x-6 gap-y-4 sm:grid-cols-2">
					<div>
						<dt class="text-[11px] font-semibold uppercase tracking-wider text-faint">Manufacturer</dt>
						<dd class="mt-0.5 text-sm">{item.manufacturer || '—'}</dd>
					</div>
					<div>
						<dt class="text-[11px] font-semibold uppercase tracking-wider text-faint">Model</dt>
						<dd class="mt-0.5 text-sm">{item.model || '—'}</dd>
					</div>
					<div>
						<dt class="text-[11px] font-semibold uppercase tracking-wider text-faint">Serial number</dt>
						<dd class="mono mt-0.5 break-all text-sm">{item.serialNumber || '—'}</dd>
					</div>
					<div>
						<dt class="text-[11px] font-semibold uppercase tracking-wider text-faint">Barcode / QR</dt>
						<dd class="mono mt-0.5 break-all text-sm">{item.barcode || '—'}</dd>
					</div>
					<div>
						<dt class="text-[11px] font-semibold uppercase tracking-wider text-faint">Category</dt>
						<dd class="mt-0.5 text-sm">{item.categoryName}</dd>
					</div>
					<div>
						<dt class="text-[11px] font-semibold uppercase tracking-wider text-faint">Status</dt>
						<dd class="mt-0.5 text-sm">{STATUS_LABELS[item.status]}</dd>
					</div>
					<div>
						<dt class="text-[11px] font-semibold uppercase tracking-wider text-faint">Quantity</dt>
						<dd class="mt-0.5 text-sm">{item.quantity}</dd>
					</div>
				</dl>
				{#if item.notes}
					<div class="mt-5 border-t border-line pt-4">
						<h3 class="text-[11px] font-semibold uppercase tracking-wider text-faint">Notes</h3>
						<p class="mt-1.5 whitespace-pre-line break-words text-sm leading-relaxed text-muted">{item.notes}</p>
					</div>
				{/if}
			</section>

			<section class="card p-5 sm:p-6">
				<div class="flex items-center justify-between gap-3">
					<div>
						<h2 class="section-title">Components</h2>
						<p class="mt-0.5 text-xs text-faint">Items installed in this item</p>
					</div>
					<a href={`/items/new?parent=${item.id}`} class="btn btn-secondary btn-sm">
						<Plus size={14} aria-hidden="true" /> Add component
					</a>
				</div>
				{#if item.components.length === 0}
					<p class="mt-4 rounded-xl border border-dashed border-line-strong bg-surface-2/30 px-4 py-5 text-sm text-muted">
						No components recorded. Use “Add component” for RAM, drives or other parts installed
						in this item.
					</p>
				{:else}
					<ul class="mt-4 divide-y divide-line/70">
						{#each item.components as component (component.id)}
							<li>
								<a href={`/items/${component.id}`} class="flex items-center gap-3 py-2.5 transition-colors hover:text-accent">
									<CornerDownRight size={15} class="shrink-0 text-faint" aria-hidden="true" />
									<ItemThumb imageId={component.coverImageId} name={component.name} className="h-9 w-9" />
									<span class="min-w-0 flex-1 truncate text-sm font-medium">{component.name}</span>
									{#if component.quantity > 1}
										<span class="shrink-0 rounded-md bg-surface-2 px-1.5 py-0.5 text-[11px] font-medium text-muted">×{component.quantity}</span>
									{/if}
									<StatusBadge status={component.status} />
								</a>
							</li>
						{/each}
					</ul>
				{/if}
			</section>
		</div>

		<div class="space-y-5">
			<section class="card p-5 sm:p-6">
				<h2 class="section-title">Locations</h2>
				<div class="mt-4 space-y-3">
					<div class="rounded-xl border border-line bg-surface-2/35 p-3.5">
						<div class="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-accent">
							<MapPin size={14} aria-hidden="true" /> Usage location
						</div>
						{#if item.usagePath}
							<p class="mt-1.5 text-sm font-medium">{item.usagePath}</p>
							<a href={`/items?usage=${item.usageLocationId}`} class="mt-1 inline-block text-xs text-faint hover:text-accent">
								Show items used here
							</a>
						{:else}
							<p class="mt-1.5 text-sm text-faint">Not set</p>
						{/if}
					</div>
					<div class="rounded-xl border border-line bg-surface-2/35 p-3.5">
						<div class="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-info">
							<MapPin size={14} aria-hidden="true" /> Storage location
						</div>
						{#if item.storagePath}
							<p class="mt-1.5 text-sm font-medium">{item.storagePath}</p>
							<a href={`/items?storage=${item.storageLocationId}`} class="mt-1 inline-block text-xs text-faint hover:text-accent">
								Show items stored here
							</a>
						{:else}
							<p class="mt-1.5 text-sm text-faint">Not set</p>
						{/if}
					</div>
				</div>
			</section>

			<section class="card p-5 sm:p-6">
				<h2 class="section-title">Installed in</h2>
				{#if item.parentItemId}
					<a
						href={`/items/${item.parentItemId}`}
						class="mt-3 flex items-center gap-2 rounded-xl border border-line bg-surface-2/35 px-3.5 py-3 text-sm font-medium transition-colors hover:border-accent/50 hover:text-accent"
					>
						<CornerDownRight size={15} class="text-faint" aria-hidden="true" />
						{item.parentName || 'Parent item'}
					</a>
				{:else}
					<p class="mt-3 text-sm text-faint">
						This item is not recorded as a component of another item.
					</p>
				{/if}
			</section>

			<section class="card p-5 sm:p-6">
				<h2 class="section-title">Record</h2>
				<dl class="mt-4 space-y-3 text-sm">
					<div class="flex items-start justify-between gap-3">
						<dt class="text-muted">Item ID</dt>
						<dd class="mono text-right text-xs">{formatItemId(item.id)}</dd>
					</div>
					<div class="flex items-start justify-between gap-3">
						<dt class="text-muted">Created</dt>
						<dd class="text-right text-xs">{formatDateTime(item.createdAt)}</dd>
					</div>
					<div class="flex items-start justify-between gap-3">
						<dt class="text-muted">Last updated</dt>
						<dd class="text-right text-xs">{formatDateTime(item.updatedAt)}</dd>
					</div>
					<div class="flex items-start justify-between gap-3">
						<dt class="text-muted">Photos</dt>
						<dd class="text-right text-xs">{pluralize(item.images.length, 'photo')}</dd>
					</div>
					<div class="flex items-start justify-between gap-3">
						<dt class="text-muted">Components</dt>
						<dd class="text-right text-xs">{pluralize(item.components.length, 'component')}</dd>
					</div>
				</dl>
			</section>
		</div>
	</div>
</div>
