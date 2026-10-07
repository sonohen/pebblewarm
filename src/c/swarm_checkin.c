/*
 * Copyright (C) 2026 sonohen
 * Released under the MIT License
 * https://opensource.org/licenses/mit-license.php
 */

#include <pebble.h>

// These values are deliberately shared with src/pkjs/index.js. Keeping the
// protocol small lets the application work on every Pebble SDK 3 platform.
enum MessageKey {
  KEY_COMMAND = 0,
  KEY_STATUS = 1,
  KEY_COUNT = 2,
  KEY_INDEX = 3,
  KEY_VENUE_ID = 4,
  KEY_VENUE_NAME = 5
};

enum Command {
  COMMAND_READY = 1,
  COMMAND_FETCH_VENUES = 2,
  COMMAND_VENUES_BEGIN = 3,
  COMMAND_VENUE = 4,
  COMMAND_VENUES_END = 5,
  COMMAND_CHECK_IN = 6,
  COMMAND_CHECK_IN_SUCCESS = 7,
  COMMAND_ERROR = 8,
  COMMAND_REFRESH_VENUES = 9
};

#define MAX_VENUES 10
#define VENUE_ID_SIZE 80
#define VENUE_NAME_SIZE 64
#define MENU_TEXT_PADDING 6
#define MENU_ROW_HEIGHT 56
#define CHECK_MARK_WIDTH 24
#define CHECK_MARK_DURATION_MS (5 * 1000)
#define ERROR_TEXT_SIZE 96

typedef struct {
  char id[VENUE_ID_SIZE];
  char name[VENUE_NAME_SIZE];
  bool checked_in;
} Venue;

static Window *s_window;
static MenuLayer *s_menu_layer;
static ActionBarLayer *s_action_bar;
static GBitmap *s_up_icon;
static GBitmap *s_down_icon;
static GBitmap *s_check_icon;
static Venue s_venues[MAX_VENUES];
static uint8_t s_venue_count;
static AppTimer *s_check_timers[MAX_VENUES];
static uint8_t s_check_timer_contexts[MAX_VENUES];
static TextLayer *s_status_text_layer;
static Window *s_error_window;
static TextLayer *s_error_text_layer;
static char s_error_text[ERROR_TEXT_SIZE];

static void show_error(const char *text) {
  snprintf(s_error_text, sizeof(s_error_text), "%s", text ? text : "Request failed");
  if (s_status_text_layer) {
    layer_set_hidden(text_layer_get_layer(s_status_text_layer), true);
  }
  if (!window_stack_contains_window(s_error_window)) {
    window_stack_push(s_error_window, true);
  } else if (s_error_text_layer) {
    text_layer_set_text(s_error_text_layer, s_error_text);
  }
}

static void set_main_status(const char *text) {
  if (!s_status_text_layer) {
    return;
  }
  text_layer_set_text(s_status_text_layer, text);
  layer_set_hidden(text_layer_get_layer(s_status_text_layer), text == NULL);
}

static void clear_check_mark_timer_handler(void *context) {
  uint8_t index = *(const uint8_t *)context;
  if (index >= MAX_VENUES) {
    return;
  }
  s_check_timers[index] = NULL;
  s_venues[index].checked_in = false;
  layer_mark_dirty(menu_layer_get_layer(s_menu_layer));
}

static void clear_all_check_marks(void) {
  for (uint8_t index = 0; index < MAX_VENUES; index += 1) {
    if (s_check_timers[index]) {
      app_timer_cancel(s_check_timers[index]);
      s_check_timers[index] = NULL;
    }
    s_venues[index].checked_in = false;
  }
}

static void show_check_mark(uint8_t index, uint32_t remaining_ms) {
  if (index >= MAX_VENUES || remaining_ms == 0) {
    return;
  }
  if (s_check_timers[index]) {
    app_timer_cancel(s_check_timers[index]);
  }
  s_venues[index].checked_in = true;
  s_check_timer_contexts[index] = index;
  s_check_timers[index] = app_timer_register(remaining_ms, clear_check_mark_timer_handler,
                                             &s_check_timer_contexts[index]);
}

static void send_command(int32_t command, const char *venue_id) {
  DictionaryIterator *iter;
  AppMessageResult result = app_message_outbox_begin(&iter);
  if (result != APP_MSG_OK) {
    show_error("Phone unavailable");
    return;
  }

  DictionaryResult write_result = dict_write_int32(iter, KEY_COMMAND, command);
  if (write_result == DICT_OK && venue_id) {
    write_result = dict_write_cstring(iter, KEY_VENUE_ID, venue_id);
  }
  if (write_result != DICT_OK) {
    show_error("Could not prepare request");
    return;
  }
  dict_write_end(iter);
  result = app_message_outbox_send();
  if (result != APP_MSG_OK) {
    show_error("Could not send request");
  }
}

static uint16_t menu_get_num_rows(MenuLayer *menu_layer, uint16_t section_index, void *context) {
  (void)menu_layer;
  (void)section_index;
  (void)context;
  return s_venue_count;
}

static GFont menu_font(void) {
  return fonts_get_system_font(FONT_KEY_GOTHIC_24_BOLD);
}

static int16_t menu_get_cell_height(MenuLayer *menu_layer, MenuIndex *cell_index, void *context) {
  (void)menu_layer;
  (void)cell_index;
  (void)context;
  return MENU_ROW_HEIGHT;
}

static void menu_draw_row(GContext *ctx, const Layer *cell_layer, MenuIndex *cell_index,
                          void *context) {
  (void)context;
  if (cell_index->row >= s_venue_count) {
    return;
  }

  GRect bounds = layer_get_bounds(cell_layer);
  MenuIndex selected = menu_layer_get_selected_index(s_menu_layer);
  bool highlighted = selected.row == cell_index->row;
  graphics_context_set_fill_color(ctx, highlighted ? GColorBlack : GColorWhite);
  graphics_fill_rect(ctx, bounds, 0, GCornerNone);
  graphics_context_set_text_color(ctx, highlighted ? GColorWhite : GColorBlack);

  // 56 px accommodates two 24 px lines on every supported Pebble display.
  // TrailingEllipsis wraps at word boundaries, then adds an ellipsis when the
  // full venue name cannot fit in those two lines.
  int16_t text_x = MENU_TEXT_PADDING;
  if (s_venues[cell_index->row].checked_in) {
    graphics_context_set_stroke_color(ctx, highlighted ? GColorWhite : GColorBlack);
    graphics_context_set_stroke_width(ctx, 3);
    graphics_draw_line(ctx, GPoint(MENU_TEXT_PADDING + 1, 29), GPoint(MENU_TEXT_PADDING + 6, 35));
    graphics_draw_line(ctx, GPoint(MENU_TEXT_PADDING + 6, 35), GPoint(MENU_TEXT_PADDING + 17, 18));
    text_x += CHECK_MARK_WIDTH;
  }
  int16_t text_width = bounds.size.w - text_x - MENU_TEXT_PADDING;
  GSize text_size = graphics_text_layout_get_content_size(
      s_venues[cell_index->row].name, menu_font(), GRect(0, 0, text_width, bounds.size.h),
      GTextOverflowModeTrailingEllipsis, GTextAlignmentLeft);
  // The system font's baseline makes geometric centering appear slightly low.
  int16_t text_y = (bounds.size.h - text_size.h) / 2 - 4;
  GRect text_box = GRect(text_x, text_y, text_width, text_size.h);
  graphics_draw_text(ctx, s_venues[cell_index->row].name, menu_font(), text_box,
                     GTextOverflowModeTrailingEllipsis, GTextAlignmentLeft, NULL);
}

static void check_in_selected_venue(void) {
  if (!s_venue_count) {
    return;
  }
  MenuIndex selected = menu_layer_get_selected_index(s_menu_layer);
  if (selected.row >= s_venue_count) {
    return;
  }
  send_command(COMMAND_CHECK_IN, s_venues[selected.row].id);
}

static void select_long_click_handler(ClickRecognizerRef recognizer, void *context) {
  (void)recognizer;
  (void)context;
  check_in_selected_venue();
}

static void move_selection(int8_t offset) {
  if (!s_venue_count) {
    return;
  }
  MenuIndex selected = menu_layer_get_selected_index(s_menu_layer);
  int16_t row = selected.row + offset;
  if (row < 0 || row >= s_venue_count) {
    return;
  }
  selected.row = row;
  menu_layer_set_selected_index(s_menu_layer, selected, MenuRowAlignCenter, true);
}

static void up_click_handler(ClickRecognizerRef recognizer, void *context) {
  (void)recognizer;
  (void)context;
  move_selection(-1);
}

static void down_click_handler(ClickRecognizerRef recognizer, void *context) {
  (void)recognizer;
  (void)context;
  move_selection(1);
}

static void down_long_click_handler(ClickRecognizerRef recognizer, void *context) {
  (void)recognizer;
  (void)context;
  set_main_status("Finding nearby places...");
  send_command(COMMAND_REFRESH_VENUES, NULL);
}

static void action_bar_click_config_provider(void *context) {
  (void)context;
  window_single_click_subscribe(BUTTON_ID_UP, up_click_handler);
  window_single_click_subscribe(BUTTON_ID_DOWN, down_click_handler);
  window_long_click_subscribe(BUTTON_ID_DOWN, 700, down_long_click_handler, NULL);
  window_long_click_subscribe(BUTTON_ID_SELECT, 700, select_long_click_handler, NULL);
}

// MenuLayer retains this structure after menu_layer_set_callbacks() returns.
// It must therefore have static storage duration rather than be a compound
// literal allocated on window_load()'s stack.
static const MenuLayerCallbacks s_menu_callbacks = {
    .get_num_rows = menu_get_num_rows,
    .get_cell_height = menu_get_cell_height,
    .draw_row = menu_draw_row,
};

static void copy_venue_name(char *destination, size_t size, const char *source) {
  size_t length = strlen(source);
  if (length >= size) {
    length = size - 1;
    // Do not split a UTF-8 sequence when fitting a name in the watch buffer.
    while (length > 0 && ((unsigned char)source[length] & 0xc0) == 0x80) {
      length -= 1;
    }
  }
  memcpy(destination, source, length);
  destination[length] = '\0';
}

static bool tuple_is_int32(const Tuple *tuple) {
  return tuple && tuple->type == TUPLE_INT && tuple->length == sizeof(int32_t);
}

static bool tuple_is_string(const Tuple *tuple) {
  return tuple && tuple->type == TUPLE_CSTRING && tuple->length > 0 &&
         memchr(tuple->value->cstring, '\0', tuple->length) != NULL;
}

static void inbox_received_callback(DictionaryIterator *iter, void *context) {
  (void)context;
  Tuple *command_tuple = dict_find(iter, KEY_COMMAND);
  if (!tuple_is_int32(command_tuple)) {
    return;
  }

  int32_t command = command_tuple->value->int32;
  Tuple *status_tuple = dict_find(iter, KEY_STATUS);

  switch (command) {
    case COMMAND_READY:
      // PebbleKit JS has started, so AppMessage can now safely request data.
      set_main_status("Finding nearby places...");
      send_command(COMMAND_FETCH_VENUES, NULL);
      break;

    case COMMAND_VENUES_BEGIN:
      clear_all_check_marks();
      s_venue_count = 0;
      set_main_status("Finding nearby places...");
      menu_layer_reload_data(s_menu_layer);
      break;

    case COMMAND_VENUE: {
      Tuple *index_tuple = dict_find(iter, KEY_INDEX);
      Tuple *id_tuple = dict_find(iter, KEY_VENUE_ID);
      Tuple *name_tuple = dict_find(iter, KEY_VENUE_NAME);
      if (!tuple_is_int32(index_tuple) || !tuple_is_string(id_tuple) ||
          !tuple_is_string(name_tuple) || id_tuple->length > VENUE_ID_SIZE ||
          strlen(id_tuple->value->cstring) == 0) {
        break;
      }
      int32_t index = index_tuple->value->int32;
      if (index < 0 || index >= MAX_VENUES) {
        break;
      }
      snprintf(s_venues[index].id, VENUE_ID_SIZE, "%s", id_tuple->value->cstring);
      copy_venue_name(s_venues[index].name, VENUE_NAME_SIZE, name_tuple->value->cstring);
      s_venues[index].checked_in = false;
      if ((uint8_t)(index + 1) > s_venue_count) {
        s_venue_count = (uint8_t)(index + 1);
      }
      break;
    }

    case COMMAND_VENUES_END:
      if (!s_venue_count) {
        show_error("No nearby places found");
      }
      set_main_status(NULL);
      menu_layer_reload_data(s_menu_layer);
      if (s_venue_count) {
        menu_layer_set_selected_index(s_menu_layer, (MenuIndex){.section = 0, .row = 0},
                                      MenuRowAlignTop, false);
      }
      break;

    case COMMAND_CHECK_IN_SUCCESS: {
      Tuple *id_tuple = dict_find(iter, KEY_VENUE_ID);
      if (tuple_is_string(id_tuple)) {
        for (uint8_t index = 0; index < s_venue_count; index += 1) {
          if (strcmp(s_venues[index].id, id_tuple->value->cstring) == 0) {
            show_check_mark(index, CHECK_MARK_DURATION_MS);
            layer_mark_dirty(menu_layer_get_layer(s_menu_layer));
            break;
          }
        }
      }
      break;
    }

    case COMMAND_ERROR:
      show_error(tuple_is_string(status_tuple) ? status_tuple->value->cstring : "Request failed");
      break;

    default:
      break;
  }
}

static void inbox_dropped_callback(AppMessageResult reason, void *context) {
  (void)reason;
  (void)context;
  show_error("Phone message too large");
}

static void outbox_failed_callback(DictionaryIterator *iter, AppMessageResult reason,
                                   void *context) {
  (void)iter;
  (void)reason;
  (void)context;
  show_error("Phone unavailable");
}

static void error_window_load(Window *window) {
  Layer *root = window_get_root_layer(window);
  GRect bounds = layer_get_bounds(root);
  s_error_text_layer = text_layer_create(GRect(8, 8, bounds.size.w - 16, bounds.size.h - 16));
  text_layer_set_font(s_error_text_layer, fonts_get_system_font(FONT_KEY_GOTHIC_24_BOLD));
  text_layer_set_text_alignment(s_error_text_layer, GTextAlignmentCenter);
  text_layer_set_overflow_mode(s_error_text_layer, GTextOverflowModeWordWrap);
  text_layer_set_text(s_error_text_layer, s_error_text);
  layer_add_child(root, text_layer_get_layer(s_error_text_layer));
}

static void error_window_unload(Window *window) {
  (void)window;
  text_layer_destroy(s_error_text_layer);
  s_error_text_layer = NULL;
}

static void window_load(Window *window) {
  Layer *root = window_get_root_layer(window);
  GRect bounds = layer_get_bounds(root);

  GRect content_bounds = GRect(0, 0, bounds.size.w - ACTION_BAR_WIDTH, bounds.size.h);
  s_menu_layer = menu_layer_create(content_bounds);
  menu_layer_set_callbacks(s_menu_layer, NULL, s_menu_callbacks);
  layer_add_child(root, menu_layer_get_layer(s_menu_layer));

  s_status_text_layer = text_layer_create(content_bounds);
  text_layer_set_font(s_status_text_layer, fonts_get_system_font(FONT_KEY_GOTHIC_24_BOLD));
  text_layer_set_text_alignment(s_status_text_layer, GTextAlignmentCenter);
  text_layer_set_overflow_mode(s_status_text_layer, GTextOverflowModeWordWrap);
  text_layer_set_text(s_status_text_layer, "Starting...");
  layer_add_child(root, text_layer_get_layer(s_status_text_layer));

  s_up_icon = gbitmap_create_with_resource(RESOURCE_ID_ACTION_BAR_UP);
  s_down_icon = gbitmap_create_with_resource(RESOURCE_ID_ACTION_BAR_DOWN);
  s_check_icon = gbitmap_create_with_resource(RESOURCE_ID_ACTION_BAR_CHECK);
  s_action_bar = action_bar_layer_create();
  action_bar_layer_set_background_color(s_action_bar, GColorBlack);
  action_bar_layer_set_click_config_provider(s_action_bar, action_bar_click_config_provider);
  action_bar_layer_set_icon(s_action_bar, BUTTON_ID_UP, s_up_icon);
  action_bar_layer_set_icon(s_action_bar, BUTTON_ID_DOWN, s_down_icon);
  action_bar_layer_set_icon(s_action_bar, BUTTON_ID_SELECT, s_check_icon);
  action_bar_layer_add_to_window(s_action_bar, window);
}

static void window_unload(Window *window) {
  (void)window;
  clear_all_check_marks();
  action_bar_layer_remove_from_window(s_action_bar);
  action_bar_layer_destroy(s_action_bar);
  gbitmap_destroy(s_up_icon);
  gbitmap_destroy(s_down_icon);
  gbitmap_destroy(s_check_icon);
  text_layer_destroy(s_status_text_layer);
  menu_layer_destroy(s_menu_layer);
  s_action_bar = NULL;
  s_up_icon = NULL;
  s_down_icon = NULL;
  s_check_icon = NULL;
  s_status_text_layer = NULL;
  s_menu_layer = NULL;
}

static void init(void) {
  s_window = window_create();
  s_error_window = window_create();
  window_set_window_handlers(s_error_window, (WindowHandlers){
                                                 .load = error_window_load,
                                                 .unload = error_window_unload,
                                             });
  window_set_window_handlers(s_window, (WindowHandlers){
                                           .load = window_load,
                                           .unload = window_unload,
                                       });

  app_message_register_inbox_received(inbox_received_callback);
  app_message_register_inbox_dropped(inbox_dropped_callback);
  app_message_register_outbox_failed(outbox_failed_callback);
  AppMessageResult result = app_message_open(512, 128);

  window_stack_push(s_window, true);
  if (result != APP_MSG_OK) {
    show_error("Could not start messaging");
  }
}

static void deinit(void) {
  window_destroy(s_error_window);
  window_destroy(s_window);
}

int main(void) {
  init();
  app_event_loop();
  deinit();
}
