-- Runs only inside the temporary Factorio scenario created by raw_verifyer.py.
local options = helpers.json_to_table(options_json)
local tag_key = "__factorio_raw_verifyer_entity"
local result = {built = 0, errors = {}, warnings = {}, production = {}}
local placed = {}
local machines = {}
local outlets, delivered = {}, {}
local force, surface
local first_snapshot, middle_snapshot
local first_delivery, middle_delivery
local status_names = {}

for name, value in pairs(defines.entity_status) do
  status_names[value] = name
end

local function issue(groups, code, blueprint_entity, details)
  local group = groups[code]
  if not group then
    group = {code = code, count = 0, examples = {}}
    groups[code] = group
  end
  group.count = group.count + 1
  if #group.examples < options.limit then
    local example = details or {}
    if blueprint_entity then
      example.entity = blueprint_entity.entity_number
      example.name = blueprint_entity.name
      example.at = blueprint_entity.position
    end
    table.insert(group.examples, example)
  end
end

local function grouped(groups)
  local codes, report = {}, {}
  for code in pairs(groups) do table.insert(codes, code) end
  table.sort(codes)
  for _, code in ipairs(codes) do table.insert(report, groups[code]) end
  return report
end

local function finish()
  result.errors = grouped(result.errors)
  result.warnings = grouped(result.warnings)
  helpers.write_file("verify-blueprint.json", helpers.table_to_json(result), false)
  script.finish_test(true)
end

local function prepare_surface()
  if options.surface == "space" then
    if not remote.interfaces["space-exploration"] then
      return nil, "space_exploration_unavailable"
    end
    local orbit = remote.call("space-exploration", "get_zone_from_name", {zone_name = "Nauvis Orbit"})
    if not orbit then return nil, "orbit_unavailable" end
    surface = remote.call("space-exploration", "zone_get_make_surface", {zone_index = orbit.index})
  else
    surface = game.surfaces["nauvis"]
  end
  surface.peaceful_mode = true
  game.map_settings.pollution.enabled = false
  game.map_settings.enemy_expansion.enabled = false

  game.map_settings.enemy_expansion.enabled = false
  local enemy = game.forces.enemy
  if enemy then
    enemy.set_cease_fire(force, true)
    force.set_cease_fire(enemy, true)
  end

  local span = options.span
  surface.request_to_generate_chunks({0, 0}, math.ceil(span / 32))
  surface.force_generate_chunk_requests()
  local area = {{-span, -span}, {span, span}}
  local obstacles = surface.find_entities_filtered{
    area = area, type = {"tree", "cliff", "resource", "simple-entity", "unit", "unit-spawner", "turret"},
  }
  for _, entity in pairs(obstacles) do entity.destroy() end
  local tile = options.surface == "space" and "se-space-platform-scaffold" or "landfill"
  if not prototypes.tile[tile] then return nil, "test_tile_unavailable" end
  local tiles = {}
  for x = -span, span do
    for y = -span, span do
      tiles[#tiles + 1] = {name = tile, position = {x, y}}
    end
  end
  surface.set_tiles(tiles, false, false, false)
  for _, player in pairs(game.players) do
    if player.surface == surface then player.teleport({span - 2, span - 2}, surface) end
  end
  return true
end

local function insert_requested_items(entity, proxy, original)
  for _, plan in ipairs(proxy.insert_plan) do
    for _, request in ipairs(plan.items.in_inventory or {}) do
      local inventory = entity.get_inventory(request.inventory)
      local slot = inventory and request.stack < #inventory and inventory[request.stack + 1]
      local item = {name = plan.id.name, quality = plan.id.quality, count = request.count or 1}
      if not slot or not slot.set_stack(item) or slot.count ~= item.count then
        issue(result.errors, "request_not_installed", original, {item = item.name, slot = request.stack})
      end
    end
  end
  proxy.destroy()
end

local function setup()
  force = game.forces.player
  local inventory = game.create_inventory(1)
  local stack = inventory[1]
  local import_status = stack.import_stack(exchange)
  if import_status ~= 0 or not stack.is_blueprint then
    return nil, "blueprint_import_" .. tostring(import_status)
  end
  local originals = stack.get_blueprint_entities() or {}
  if #originals ~= options.entities then return nil, "blueprint_entities_changed_on_import" end

  local ok, reason = prepare_surface()
  if not ok then return nil, reason end
  for _, name in ipairs(options.targets) do
    if not prototypes.item[name] and not prototypes.fluid[name] then
      return nil, "target_missing_in_game:" .. name
    end
    if options.delivery and not prototypes.item[name] then
      return nil, "delivery_supports_items_only:" .. name
    end
  end
  for _, name in ipairs(options.research) do
    local technology = force.technologies[name]
    if not technology or not technology.enabled then return nil, "research_unavailable:" .. name end
    technology.researched = true
  end
  for index, original in ipairs(originals) do
    stack.set_blueprint_entity_tag(index, tag_key, index)
    if original.recipe and force.recipes[original.recipe] then
      force.recipes[original.recipe].enabled = true
    end
  end

  local ghosts = stack.build_blueprint{
    surface = surface, force = force, position = {0, 0},
    build_mode = defines.build_mode.forced,
  }
  local entity_ghosts = {}
  for _, ghost in pairs(ghosts) do
    if ghost.valid and ghost.type == "tile-ghost" then
      local revived = ghost.revive{raise_revive = true}
      if not revived and ghost.valid then
        issue(result.errors, "tile_not_built", nil, {name = ghost.ghost_name, at = ghost.position})
      end
    elseif ghost.valid and ghost.type == "entity-ghost" then
      local tags = ghost.tags
      local index = tags and tags[tag_key]
      if index then
        tags[tag_key] = nil
        ghost.tags = tags
        entity_ghosts[index] = ghost
      end
    end
  end
  for index, original in ipairs(originals) do
    local ghost = entity_ghosts[index]
    if ghost and ghost.valid then
      local _, entity, proxy = ghost.revive{raise_revive = true}
      if entity and entity.valid then
        entity.destructible = false
        result.built = result.built + 1
        placed[#placed + 1] = {entity = entity, original = original}
        if proxy and proxy.valid then insert_requested_items(entity, proxy, original) end
        if original.recipe and entity.type == "assembling-machine" then
          local actual = entity.get_recipe()
          if not actual or actual.name ~= original.recipe then
            issue(result.errors, "recipe_not_set", original, {recipe = original.recipe})
          end
        end
        if entity.type == "furnace" or
            (entity.type == "assembling-machine" and (original.recipe or entity.get_recipe())) then
          machines[#machines + 1] = {entity = entity, original = original, status = {}, start = 0}
        end
      else
        issue(result.errors, "entity_not_revived", original)
      end
    else
      issue(result.errors, "entity_not_placed", original)
    end
  end
  inventory.destroy()
  if options.delivery then
    result.outlets = {count = 0, examples = {}}
    for _, entry in ipairs(placed) do
      local entity, original = entry.entity, entry.original
      local settings = original.infinity_settings
      local empty_infinity = entity.name == "infinity-chest" and settings and
        settings.remove_unfiltered_items and not next(settings.filters or {})
      if entity.name == "creative-mod_void-chest" or empty_infinity then
        if entity.name == "creative-mod_void-chest" then
          local position = entity.position
          entity.destroy{raise_destroy = true}
          entity = surface.create_entity{name = "infinity-chest", position = position, force = force}
          if not entity then return nil, "measurement_chest_not_created:" .. original.entity_number end
          entry.entity = entity
        end
        entity.remove_unfiltered_items = false
        outlets[#outlets + 1] = entity.get_inventory(defines.inventory.chest)
        result.outlets.count = result.outlets.count + 1
        if #result.outlets.examples < options.limit then
          result.outlets.examples[#result.outlets.examples + 1] = {entity = original.entity_number, at = original.position}
        end
      end
    end
  end
  return true
end

local function count_outlets()
  for _, inventory in ipairs(outlets) do
    if inventory.valid then
      for _, stack in ipairs(inventory.get_contents()) do
        delivered[stack.name] = (delivered[stack.name] or 0) + stack.count
      end
      inventory.clear()
    end
  end
end

local function delivery_snapshot()
  local snapshot = {}
  for name, count in pairs(delivered) do snapshot[name] = count end
  return snapshot
end

local function describe_machine(machine, status)
  local entity = machine.entity
  local recipe = entity.get_recipe()
  local inventory = entity.get_inventory(defines.inventory.crafter_input)
  local details = {status = status, samples = machine.status, missing_ingredients = {}, input_belts = {}}
  if recipe then details.recipe = recipe.name end
  for _, ingredient in ipairs(recipe and recipe.ingredients or {}) do
    local available
    if ingredient.type == "fluid" then
      available = entity.get_fluid_count(ingredient.name)
    else
      available = inventory and inventory.get_item_count(ingredient.name) or 0
    end
    if available < ingredient.amount then
      details.missing_ingredients[#details.missing_ingredients + 1] =
        {name = ingredient.name, available = available, needed_per_craft = ingredient.amount}
    end
  end
  local position, offset = entity.position, machine.original.position
  local seen = {}
  local arms = surface.find_entities_filtered{position = position, radius = 8, type = "inserter", force = force}
  for _, arm in ipairs(arms) do
    local belt = arm.pickup_target
    if #details.input_belts >= options.limit then break end
    if arm.drop_target == entity and belt and not seen[belt.unit_number] and
        (belt.type == "transport-belt" or belt.type == "underground-belt" or belt.type == "splitter") then
      seen[belt.unit_number] = true
      local lanes = {}
      for line = 1, belt.get_max_transport_line_index() do
        lanes[line] = belt.get_transport_line(line).get_contents()
      end
      details.input_belts[#details.input_belts + 1] = {
        at = {x = belt.position.x - position.x + offset.x, y = belt.position.y - position.y + offset.y},
        lanes = lanes,
      }
    end
  end
  return details
end

local function counts()
  local items = force.get_item_production_statistics(surface)
  local fluids = force.get_fluid_production_statistics(surface)
  local snapshot = {}
  if #options.targets > 0 then
    for _, name in ipairs(options.targets) do
      snapshot[name] = prototypes.fluid[name] and fluids.get_input_count(name) or items.get_input_count(name)
    end
  else
    for name, count in pairs(items.input_counts) do snapshot[name] = count end
    for name, count in pairs(fluids.input_counts) do snapshot[name] = count end
  end
  return snapshot
end

local function inspect_connections()
  for _, entry in ipairs(placed) do
    local entity, original = entry.entity, entry.original
    if not entity.valid then
      issue(result.errors, "entity_removed_during_run", original)
    else
      local status = status_names[entity.status]
      if status == "no_power" or status == "not_connected_to_electric_network" then
        issue(result.errors, "no_power", original, {status = status})
      end
      if entity.type == "underground-belt" and not entity.underground_belt_neighbour then
        issue(result.errors, "underground_belt_unpaired", original)
      elseif entity.type == "inserter" and
          (not entity.pickup_target or not entity.drop_target) then
        issue(result.warnings, "inserter_endpoint_unbound", original,
          {pickup = entity.pickup_target ~= nil, drop = entity.drop_target ~= nil})
      end
    end
  end
end

local function finish_measurement()
  local last = counts()
  for name, count in pairs(last) do
    local middle = middle_snapshot[name] or 0
    result.production[name] = {middle - (first_snapshot[name] or 0), count - middle}
  end
  if options.delivery then
    result.delivery, result.other_delivered = {}, {}
    for name, count in pairs(delivered) do
      local first, middle = first_delivery[name] or 0, middle_delivery[name] or 0
      local is_target = false
      for _, target in ipairs(options.targets) do
        if name == target then is_target = true break end
      end
      if is_target or #options.targets == 0 then
        result.delivery[name] = {middle - first, count - middle}
      elseif count > first then
        result.other_delivered[name] = count - first
      end
    end
  end
  inspect_connections()

  for _, machine in ipairs(machines) do
    local entity = machine.entity
    if entity.valid then
      local dominant, samples = "unknown", 0
      for name, count in pairs(machine.status) do
        if count > samples or (count == samples and name < dominant) then
          dominant, samples = name, count
        end
      end
      if entity.products_finished == machine.start then
        local details = machine.last_shortage or describe_machine(machine, dominant)
        details.dominant_status = dominant
        issue(result.errors, "machine_idle", machine.original, details)
      elseif dominant ~= "working" and dominant ~= "normal" then
        local details = machine.last_shortage or describe_machine(machine, dominant)
        details.dominant_status = dominant
        issue(result.warnings, "machine_often_waiting", machine.original, details)
      end
    end
  end
  finish()
end

script.on_event(defines.events.on_tick, function(event)
  local tick = event.tick - 1
  if tick == 0 then
    local ok, reason = setup()
    if not ok then
      result.setup_error = reason
      finish()
      return
    end
  end
  if options.delivery and (tick % 30 == 0 or tick == options.warmup) then count_outlets() end
  if tick == options.warmup then
    first_snapshot = counts()
    if options.delivery then first_delivery = delivery_snapshot() end
    for _, machine in ipairs(machines) do
      if machine.entity.valid then machine.start = machine.entity.products_finished end
    end
  elseif tick == options.warmup + options.window then
    middle_snapshot = counts()
    if options.delivery then middle_delivery = delivery_snapshot() end
  elseif tick == options.warmup + 2 * options.window then
    finish_measurement()
  end
  if tick >= options.warmup and (tick - options.warmup) % 60 == 0 then
    for _, machine in ipairs(machines) do
      if machine.entity.valid then
        local status = status_names[machine.entity.status] or "unknown"
        machine.status[status] = (machine.status[status] or 0) + 1
        if not machine.last_shortage and (status == "item_ingredient_shortage" or status == "fluid_ingredient_shortage") then
          machine.last_shortage = describe_machine(machine, status)
        end
      end
    end
  end
end)
