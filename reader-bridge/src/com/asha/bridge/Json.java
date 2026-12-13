package com.asha.bridge;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * Minimal JSON reader/writer — enough for the reader's static-configuration document,
 * without adding a library dependency. Objects become LinkedHashMap (key order is kept
 * so a round-tripped document looks like the original), arrays become ArrayList,
 * integers become Long, other numbers Double.
 */
public final class Json {

	private final String text;
	private int pos;

	private Json(String text) {
		this.text = text;
	}

	public static Object parse(String text) {
		Json parser = new Json(text);
		parser.skipWhitespace();
		Object value = parser.readValue();
		parser.skipWhitespace();
		if (parser.pos < text.length() && text.charAt(parser.pos) != '\0') {
			throw parser.error("Unexpected trailing content");
		}
		return value;
	}

	public static String write(Object value) {
		StringBuilder sb = new StringBuilder();
		writeValue(sb, value);
		return sb.toString();
	}

	/** Deep copy of a parsed tree, so edits can be applied without touching the original. */
	@SuppressWarnings("unchecked")
	public static Object copy(Object value) {
		if (value instanceof Map<?, ?> map) {
			Map<String, Object> out = new LinkedHashMap<>();
			((Map<String, Object>) map).forEach((k, v) -> out.put(k, copy(v)));
			return out;
		}
		if (value instanceof List<?> list) {
			List<Object> out = new ArrayList<>();
			list.forEach(v -> out.add(copy(v)));
			return out;
		}
		return value;
	}

	// ---- Reading -------------------------------------------------------------

	private Object readValue() {
		if (pos >= text.length()) {
			throw error("Unexpected end of JSON");
		}
		char c = text.charAt(pos);
		return switch (c) {
			case '{' -> readObject();
			case '[' -> readArray();
			case '"' -> readString();
			case 't' -> readLiteral("true", Boolean.TRUE);
			case 'f' -> readLiteral("false", Boolean.FALSE);
			case 'n' -> readLiteral("null", null);
			default -> readNumber();
		};
	}

	private Map<String, Object> readObject() {
		Map<String, Object> map = new LinkedHashMap<>();
		pos++;
		skipWhitespace();
		if (peek() == '}') {
			pos++;
			return map;
		}
		while (true) {
			skipWhitespace();
			if (peek() != '"') {
				throw error("Expected property name");
			}
			String key = readString();
			skipWhitespace();
			expect(':');
			skipWhitespace();
			map.put(key, readValue());
			skipWhitespace();
			char c = next();
			if (c == '}') {
				return map;
			}
			if (c != ',') {
				throw error("Expected ',' or '}'");
			}
		}
	}

	private List<Object> readArray() {
		List<Object> list = new ArrayList<>();
		pos++;
		skipWhitespace();
		if (peek() == ']') {
			pos++;
			return list;
		}
		while (true) {
			skipWhitespace();
			list.add(readValue());
			skipWhitespace();
			char c = next();
			if (c == ']') {
				return list;
			}
			if (c != ',') {
				throw error("Expected ',' or ']'");
			}
		}
	}

	private String readString() {
		pos++;
		StringBuilder sb = new StringBuilder();
		while (true) {
			char c = next();
			if (c == '"') {
				return sb.toString();
			}
			if (c != '\\') {
				sb.append(c);
				continue;
			}
			char e = next();
			switch (e) {
				case '"', '\\', '/' -> sb.append(e);
				case 'b' -> sb.append('\b');
				case 'f' -> sb.append('\f');
				case 'n' -> sb.append('\n');
				case 'r' -> sb.append('\r');
				case 't' -> sb.append('\t');
				case 'u' -> {
					if (pos + 4 > text.length()) {
						throw error("Bad unicode escape");
					}
					sb.append((char) Integer.parseInt(text.substring(pos, pos + 4), 16));
					pos += 4;
				}
				default -> throw error("Bad escape \\" + e);
			}
		}
	}

	private Object readNumber() {
		int start = pos;
		while (pos < text.length() && "+-0123456789.eE".indexOf(text.charAt(pos)) >= 0) {
			pos++;
		}
		String number = text.substring(start, pos);
		if (number.isEmpty()) {
			throw error("Unexpected character '" + text.charAt(start) + "'");
		}
		try {
			if (number.indexOf('.') < 0 && number.indexOf('e') < 0 && number.indexOf('E') < 0) {
				return Long.parseLong(number);
			}
			return Double.parseDouble(number);
		} catch (NumberFormatException e) {
			throw error("Bad number '" + number + "'");
		}
	}

	private Object readLiteral(String literal, Object value) {
		if (!text.startsWith(literal, pos)) {
			throw error("Unexpected token");
		}
		pos += literal.length();
		return value;
	}

	private void skipWhitespace() {
		while (pos < text.length() && Character.isWhitespace(text.charAt(pos))) {
			pos++;
		}
	}

	private char peek() {
		return pos < text.length() ? text.charAt(pos) : '\0';
	}

	private char next() {
		if (pos >= text.length()) {
			throw error("Unexpected end of JSON");
		}
		return text.charAt(pos++);
	}

	private void expect(char c) {
		if (next() != c) {
			throw error("Expected '" + c + "'");
		}
	}

	private IllegalArgumentException error(String message) {
		return new IllegalArgumentException(message + " at position " + pos);
	}

	// ---- Writing -------------------------------------------------------------

	private static void writeValue(StringBuilder sb, Object value) {
		if (value == null) {
			sb.append("null");
		} else if (value instanceof String s) {
			writeString(sb, s);
		} else if (value instanceof Map<?, ?> map) {
			sb.append('{');
			boolean first = true;
			for (Map.Entry<?, ?> entry : map.entrySet()) {
				if (!first) {
					sb.append(',');
				}
				first = false;
				writeString(sb, String.valueOf(entry.getKey()));
				sb.append(':');
				writeValue(sb, entry.getValue());
			}
			sb.append('}');
		} else if (value instanceof List<?> list) {
			sb.append('[');
			for (int i = 0; i < list.size(); i++) {
				if (i > 0) {
					sb.append(',');
				}
				writeValue(sb, list.get(i));
			}
			sb.append(']');
		} else if (value instanceof Double d && d == Math.rint(d) && !Double.isInfinite(d)) {
			sb.append(d.longValue());
		} else {
			sb.append(value);
		}
	}

	private static void writeString(StringBuilder sb, String s) {
		sb.append('"');
		for (char c : s.toCharArray()) {
			switch (c) {
				case '"' -> sb.append("\\\"");
				case '\\' -> sb.append("\\\\");
				case '\n' -> sb.append("\\n");
				case '\r' -> sb.append("\\r");
				case '\t' -> sb.append("\\t");
				default -> {
					if (c < 0x20) {
						sb.append(String.format("\\u%04x", (int) c));
					} else {
						sb.append(c);
					}
				}
			}
		}
		sb.append('"');
	}
}
