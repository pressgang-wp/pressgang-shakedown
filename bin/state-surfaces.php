<?php
/**
 * Pure location-rule logic for bin/seed-states.php, kept free of WordPress so
 * it can be unit-tested on its own.
 */

/**
 * The surfaces a field group's location rules point at: one per OR'd location
 * group, deduplicated.
 *
 * Within one AND group the most specific equality rule names the surface: an
 * options page, a nav-menu item, a named page or post template, the front
 * page, then a post type. `page_template == default` is an ordinary page.
 * Inequality rules and params no seeder can act on (taxonomy terms, user
 * roles) narrow where ACF shows the group but don't define a surface, so they
 * are ignored, as before.
 *
 * @param array<string, mixed> $group A decoded field group.
 * @return list<array{param: string, value: string}>
 */
function shakedown_state_surfaces(array $group): array
{
	$precedence = ['options_page', 'nav_menu_item', 'page_template', 'post_template', 'page_type', 'post_type'];
	$surfaces = [];

	foreach ((array) ($group['location'] ?? []) as $andGroup) {
		$rules = [];
		foreach ((array) $andGroup as $rule) {
			if (($rule['operator'] ?? '') === '==' && in_array($rule['param'] ?? '', $precedence, true)) {
				$rules[$rule['param']] ??= (string) $rule['value'];
			}
		}

		if (($rules['page_template'] ?? null) === 'default') {
			unset($rules['page_template']);
			$rules['post_type'] ??= 'page';
		}

		foreach ($precedence as $param) {
			if (isset($rules[$param])) {
				$surfaces["{$param}={$rules[$param]}"] = ['param' => $param, 'value' => $rules[$param]];
				break;
			}
		}
	}

	return array_values($surfaces);
}
