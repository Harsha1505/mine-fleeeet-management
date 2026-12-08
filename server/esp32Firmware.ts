export type FirmwareTemplateType = 'combined' | 'gps' | 'rfid' | 'ir' | 'hx711';

export interface FirmwareSnippetMeta {
  type: FirmwareTemplateType;
  filename: string;
  title: string;
  description: string;
  libraries: string[];
  code: string;
}

function normalizeEndpoint(originUrl: string): string {
  return `${originUrl.replace(/\/$/, '')}/api/iot/ingest`;
}

export function buildCombinedWifiSketch(params: {
  originUrl: string;
  mineId?: string;
  deviceId?: string;
  equipmentId?: string;
  locationId?: string;
}): string {
  const apiUrl = normalizeEndpoint(params.originUrl);
  const mineId = params.mineId || 'MINE-BCCPL';
  const deviceId = params.deviceId || 'BCCPL-ESP32-NODE01';
  const equipmentId = params.equipmentId || 'DT-201';
  const locationId = params.locationId || 'CR-01';

  return `/*
 * ============================================================================
 * StrataOps Direct Wi-Fi ESP32 Multi-Sensor Telemetry Node (Arduino IDE)
 * ============================================================================
 * Communicates directly with your deployed StrataOps HTTPS backend over Wi-Fi.
 * NO laptop, NO USB-to-Python bridge required after flashing.
 *
 * Sensors supported in a single combined JSON POST:
 *   1. NEO-6M / U-Blox GPS Module (UART2)
 *   2. MFRC522 13.56 MHz RFID Reader (SPI)
 *   3. IR Obstacle / Presence Sensor (Digital GPIO)
 *   4. HX711 24-bit Load Cell Amplifier (DOUT/SCK)
 *
 * Required Arduino IDE Libraries (Tools -> Manage Libraries):
 *   - ArduinoJson (by Benoit Blanchon) v7+
 *   - MFRC522 (by GithubCommunity)
 *   - HX711 Arduino Library (by Bogdan Necula)
 *   - TinyGPSPlus (by Mikal Hart)
 *
 * Board Package: esp32 by Espressif Systems (Board: ESP32 Dev Module)
 * ============================================================================
 */

#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <HTTPClient.h>
#include <ArduinoJson.h>
#include <SPI.h>
#include <MFRC522.h>
#include "HX711.h"
#include <TinyGPSPlus.h>

// --------------------- 1. WI-FI & SERVER CONFIG -----------------------------
const char* WIFI_SSID         = "YOUR_MINE_WIFI_SSID";
const char* WIFI_PASSWORD     = "YOUR_MINE_WIFI_PASSWORD";

// Deployed StrataOps HTTPS Ingestion Endpoint
const char* STRATAOPS_API_URL = "${apiUrl}";

// Per-device API token generated in StrataOps -> IoT Connectivity
// NEVER put admin email/password in ESP32 firmware!
const char* DEVICE_API_TOKEN  = "PASTE_YOUR_DEVICE_TOKEN_HERE";

const char* MINE_ID           = "${mineId}";
const char* DEVICE_ID         = "${deviceId}";
const char* EQUIPMENT_ID      = "${equipmentId}";
const char* LOCATION_ID       = "${locationId}";

// --------------------- 2. HARDWARE PIN MAPPING ------------------------------
#define RFID_SS_PIN    5
#define RFID_RST_PIN   22
#define HX711_DOUT_PIN 16
#define HX711_SCK_PIN  4
#define IR_SENSOR_PIN  27
#define GPS_RX_PIN     17   // Connect to GPS module TX
#define GPS_TX_PIN     18   // Connect to GPS module RX

// --------------------- 3. CALIBRATION & TIMING ------------------------------
// Determine CALIBRATION_FACTOR with a known reference weight (in kg)
float HX711_CALIBRATION_FACTOR = 2280.0f;
const unsigned long POST_INTERVAL_MS      = 5000;   // Send telemetry every 5s
const unsigned long WIFI_RETRY_INTERVAL_MS = 10000; // Reconnect Wi-Fi every 10s
const int MAX_RETRY_QUEUE = 6;                      // Local buffer for transient drops

// --------------------- 4. SENSOR OBJECTS & STATE ----------------------------
MFRC522 rfid(RFID_SS_PIN, RFID_RST_PIN);
HX711 scale;
TinyGPSPlus gps;
HardwareSerial gpsSerial(2);

bool hx711Ready = false;
bool rfidHardwarePresent = false;
String pendingRfidTag = "";
unsigned long lastPostMs = 0;
unsigned long lastWifiAttemptMs = 0;

// Simple ring buffer for failed HTTPS packets
String retryQueue[MAX_RETRY_QUEUE];
int retryHead = 0;
int retryCount = 0;

void enqueueRetry(const String& payload) {
  int idx = (retryHead + retryCount) % MAX_RETRY_QUEUE;
  if (retryCount == MAX_RETRY_QUEUE) {
    retryHead = (retryHead + 1) % MAX_RETRY_QUEUE;
  } else {
    retryCount++;
  }
  retryQueue[idx] = payload;
}

void ensureWiFiConnected() {
  if (WiFi.status() == WL_CONNECTED) return;
  unsigned long now = millis();
  if (now - lastWifiAttemptMs < WIFI_RETRY_INTERVAL_MS) return;
  lastWifiAttemptMs = now;

  Serial.printf("[WiFi] Connecting to %s ...\\n", WIFI_SSID);
  WiFi.mode(WIFI_STA);
  WiFi.setAutoReconnect(true);
  WiFi.begin(WIFI_SSID, WIFI_PASSWORD);

  unsigned long waitStart = millis();
  while (WiFi.status() != WL_CONNECTED && millis() - waitStart < 8000) {
    delay(250);
    Serial.print(".");
  }
  if (WiFi.status() == WL_CONNECTED) {
    Serial.printf("\\n[WiFi] Connected! IP: %s | RSSI: %d dBm\\n",
                  WiFi.localIP().toString().c_str(), WiFi.RSSI());
  } else {
    Serial.println("\\n[WiFi] Connection attempt timed out. Will retry automatically.");
  }
}

bool postJsonToStrataOps(const String& jsonPayload) {
  if (WiFi.status() != WL_CONNECTED) return false;

  WiFiClientSecure client;
  // For Cloud Run HTTPS endpoints, setInsecure() avoids manual root CA rotation.
  // For strict pinning, replace with client.setCACert(GOOGLE_TRUST_SERVICES_ROOT_CA);
  client.setInsecure();

  HTTPClient http;
  http.setTimeout(8000);
  if (!http.begin(client, STRATAOPS_API_URL)) {
    Serial.println("[HTTP] Failed to initialize HTTPS client.");
    return false;
  }

  http.addHeader("Content-Type", "application/json");
  http.addHeader("X-Device-Token", DEVICE_API_TOKEN);

  int statusCode = http.POST(jsonPayload);
  String body = http.getString();
  http.end();

  if (statusCode >= 200 && statusCode < 300) {
    Serial.printf("[API OK %d] %s\\n", statusCode, body.c_str());
    return true;
  }

  Serial.printf("[API ERR %d] %s\\n", statusCode, body.c_str());
  return false;
}

void flushRetryQueue() {
  while (retryCount > 0 && WiFi.status() == WL_CONNECTED) {
    if (postJsonToStrataOps(retryQueue[retryHead])) {
      retryQueue[retryHead] = "";
      retryHead = (retryHead + 1) % MAX_RETRY_QUEUE;
      retryCount--;
    } else {
      break;
    }
  }
}

String readRfidTagIfPresent() {
  if (!rfidHardwarePresent) return "";
  if (!rfid.PICC_IsNewCardPresent() || !rfid.PICC_ReadCardSerial()) return "";

  String uid = "";
  for (byte i = 0; i < rfid.uid.size; i++) {
    if (i > 0) uid += ":";
    if (rfid.uid.uidByte[i] < 0x10) uid += "0";
    uid += String(rfid.uid.uidByte[i], HEX);
  }
  uid.toUpperCase();
  rfid.PICC_HaltA();
  rfid.PCD_StopCrypto1();
  return uid;
}

String buildCombinedTelemetryJson(const String& rfidTag) {
  JsonDocument doc;
  doc["deviceId"]    = DEVICE_ID;
  doc["mineId"]      = MINE_ID;
  doc["equipmentId"] = EQUIPMENT_ID;
  doc["locationId"]  = LOCATION_ID;
  doc["transport"]   = "wifi_https";
  doc["rssiDbm"]     = WiFi.RSSI();

  JsonObject sensors = doc["sensors"].to<JsonObject>();

  // 1. GPS Sensor (only populated when real satellite fix is valid)
  JsonObject gpsObj = sensors["gps"].to<JsonObject>();
  if (gps.location.isValid() && gps.location.age() < 15000) {
    gpsObj["connected"]  = true;
    gpsObj["lat"]        = gps.location.lat();
    gpsObj["lng"]        = gps.location.lng();
    gpsObj["speedKmh"]   = gps.speed.isValid() ? gps.speed.kmph() : 0.0;
    gpsObj["headingDeg"] = gps.course.isValid() ? gps.course.deg() : 0.0;
    gpsObj["satellites"] = gps.satellites.isValid() ? (int)gps.satellites.value() : 0;
  } else {
    gpsObj["connected"] = false;
  }

  // 2. RFID Sensor
  JsonObject rfidObj = sensors["rfid"].to<JsonObject>();
  rfidObj["connected"] = rfidHardwarePresent;
  if (rfidTag.length() > 0) {
    rfidObj["tagId"] = rfidTag;
  }

  // 3. IR Presence Sensor (active-LOW obstacle detection modules)
  JsonObject irObj = sensors["ir"].to<JsonObject>();
  bool objectDetected = (digitalRead(IR_SENSOR_PIN) == LOW);
  irObj["connected"] = true;
  irObj["detected"]  = objectDetected;

  // 4. HX711 Load Cell Sensor
  JsonObject lcObj = sensors["loadCell"].to<JsonObject>();
  if (hx711Ready && scale.wait_ready_timeout(200)) {
    long rawVal = scale.read_average(5);
    float weightKg = max(0.0f, scale.get_units(5));
    lcObj["connected"] = true;
    lcObj["raw"]       = rawVal;
    lcObj["weightKg"]  = round(weightKg * 100.0f) / 100.0f;
    lcObj["tonnes"]    = round((weightKg / 1000.0f) * 1000.0f) / 1000.0f;
  } else {
    lcObj["connected"] = false;
  }

  String output;
  serializeJson(doc, output);
  return output;
}

void setup() {
  Serial.begin(115200);
  delay(500);
  Serial.println("\\n=== StrataOps Direct Wi-Fi ESP32 Node Booting ===");

  pinMode(IR_SENSOR_PIN, INPUT_PULLUP);

  // Initialize MFRC522 RFID
  SPI.begin();
  rfid.PCD_Init();
  byte rfidVer = rfid.PCD_ReadRegister(MFRC522::VersionReg);
  rfidHardwarePresent = (rfidVer != 0x00 && rfidVer != 0xFF);
  Serial.printf("[RFID] VersionReg=0x%02X (%s)\\n", rfidVer,
                rfidHardwarePresent ? "Detected" : "Not Connected");

  // Initialize HX711 Load Cell
  scale.begin(HX711_DOUT_PIN, HX711_SCK_PIN);
  if (scale.wait_ready_timeout(1000)) {
    scale.set_scale(HX711_CALIBRATION_FACTOR);
    scale.tare();
    hx711Ready = true;
    Serial.println("[HX711] Ready and tared.");
  } else {
    hx711Ready = false;
    Serial.println("[HX711] Not Connected (will report connected:false).");
  }

  // Initialize NEO-6M GPS UART2
  gpsSerial.begin(9600, SERIAL_8N1, GPS_RX_PIN, GPS_TX_PIN);
  Serial.println("[GPS] UART2 initialized at 9600 baud.");

  ensureWiFiConnected();
}

void loop() {
  // Continuously feed GPS NMEA stream
  while (gpsSerial.available() > 0) {
    gps.encode(gpsSerial.read());
  }

  // Reconnect Wi-Fi automatically if dropped
  ensureWiFiConnected();
  if (retryCount > 0 && WiFi.status() == WL_CONNECTED) {
    flushRetryQueue();
  }

  // Immediate event-driven transmission when an RFID tag is scanned
  String scannedUid = readRfidTagIfPresent();
  if (scannedUid.length() > 0) {
    pendingRfidTag = scannedUid;
    Serial.printf("[RFID] Tag scanned: %s\\n", scannedUid.c_str());
    String payload = buildCombinedTelemetryJson(pendingRfidTag);
    pendingRfidTag = "";
    if (!postJsonToStrataOps(payload)) {
      enqueueRetry(payload);
    }
    lastPostMs = millis();
    return;
  }

  // Periodic multi-sensor heartbeat & telemetry upload
  if (millis() - lastPostMs >= POST_INTERVAL_MS) {
    lastPostMs = millis();
    String payload = buildCombinedTelemetryJson("");
    if (!postJsonToStrataOps(payload)) {
      enqueueRetry(payload);
    }
  }
}
`;
}

export function buildGpsOnlySketch(params: {
  originUrl: string;
  mineId?: string;
  deviceId?: string;
  equipmentId?: string;
}): string {
  const apiUrl = normalizeEndpoint(params.originUrl);
  return `/*
 * StrataOps Standalone ESP32 + NEO-6M GPS Tracker (Direct Wi-Fi HTTPS)
 * Libraries: TinyGPSPlus (Mikal Hart), ArduinoJson (Benoit Blanchon)
 */
#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <HTTPClient.h>
#include <ArduinoJson.h>
#include <TinyGPSPlus.h>

const char* WIFI_SSID         = "YOUR_MINE_WIFI_SSID";
const char* WIFI_PASSWORD     = "YOUR_MINE_WIFI_PASSWORD";
const char* STRATAOPS_API_URL = "${apiUrl}";
const char* DEVICE_API_TOKEN  = "PASTE_YOUR_GPS_DEVICE_TOKEN";
const char* MINE_ID           = "${params.mineId || 'MINE-BCCPL'}";
const char* DEVICE_ID         = "${params.deviceId || 'BCCPL-GPS-DT201'}";
const char* EQUIPMENT_ID      = "${params.equipmentId || 'DT-201'}";

#define GPS_RX_PIN 17
#define GPS_TX_PIN 18

TinyGPSPlus gps;
HardwareSerial gpsSerial(2);
unsigned long lastSendMs = 0;

void setup() {
  Serial.begin(115200);
  gpsSerial.begin(9600, SERIAL_8N1, GPS_RX_PIN, GPS_TX_PIN);
  WiFi.mode(WIFI_STA);
  WiFi.setAutoReconnect(true);
  WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
}

void loop() {
  while (gpsSerial.available() > 0) gps.encode(gpsSerial.read());
  if (millis() - lastSendMs < 5000) return;
  lastSendMs = millis();

  if (WiFi.status() != WL_CONNECTED) {
    WiFi.reconnect();
    return;
  }

  JsonDocument doc;
  doc["deviceId"]    = DEVICE_ID;
  doc["mineId"]      = MINE_ID;
  doc["equipmentId"] = EQUIPMENT_ID;
  JsonObject gpsObj  = doc["sensors"]["gps"].to<JsonObject>();
  if (gps.location.isValid()) {
    gpsObj["connected"]  = true;
    gpsObj["lat"]        = gps.location.lat();
    gpsObj["lng"]        = gps.location.lng();
    gpsObj["speedKmh"]   = gps.speed.kmph();
    gpsObj["headingDeg"] = gps.course.deg();
    gpsObj["satellites"] = (int)gps.satellites.value();
  } else {
    gpsObj["connected"]  = false;
  }

  String body;
  serializeJson(doc, body);

  WiFiClientSecure client;
  client.setInsecure();
  HTTPClient http;
  if (http.begin(client, STRATAOPS_API_URL)) {
    http.addHeader("Content-Type", "application/json");
    http.addHeader("X-Device-Token", DEVICE_API_TOKEN);
    int code = http.POST(body);
    Serial.printf("[GPS] HTTP %d\\n", code);
    http.end();
  }
}
`;
}

export function buildRfidOnlySketch(params: {
  originUrl: string;
  mineId?: string;
  deviceId?: string;
  locationId?: string;
}): string {
  const apiUrl = normalizeEndpoint(params.originUrl);
  return `/*
 * StrataOps Standalone ESP32 + MFRC522 RFID Checkpoint Reader (Direct Wi-Fi HTTPS)
 * Libraries: MFRC522 (GithubCommunity), ArduinoJson (Benoit Blanchon)
 */
#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <HTTPClient.h>
#include <ArduinoJson.h>
#include <SPI.h>
#include <MFRC522.h>

const char* WIFI_SSID         = "YOUR_MINE_WIFI_SSID";
const char* WIFI_PASSWORD     = "YOUR_MINE_WIFI_PASSWORD";
const char* STRATAOPS_API_URL = "${apiUrl}";
const char* DEVICE_API_TOKEN  = "PASTE_YOUR_RFID_DEVICE_TOKEN";
const char* MINE_ID           = "${params.mineId || 'MINE-BCCPL'}";
const char* DEVICE_ID         = "${params.deviceId || 'BCCPL-RFID-CR01'}";
const char* LOCATION_ID       = "${params.locationId || 'CR-01'}"; // Use LZ-01 at loading bench or CR-01 at crusher

#define RFID_SS_PIN  5
#define RFID_RST_PIN 22

MFRC522 rfid(RFID_SS_PIN, RFID_RST_PIN);

void setup() {
  Serial.begin(115200);
  SPI.begin();
  rfid.PCD_Init();
  WiFi.mode(WIFI_STA);
  WiFi.setAutoReconnect(true);
  WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
}

void loop() {
  if (!rfid.PICC_IsNewCardPresent() || !rfid.PICC_ReadCardSerial()) return;

  String uid = "";
  for (byte i = 0; i < rfid.uid.size; i++) {
    if (i > 0) uid += ":";
    if (rfid.uid.uidByte[i] < 0x10) uid += "0";
    uid += String(rfid.uid.uidByte[i], HEX);
  }
  uid.toUpperCase();
  rfid.PICC_HaltA();
  rfid.PCD_StopCrypto1();

  if (WiFi.status() != WL_CONNECTED) return;

  JsonDocument doc;
  doc["deviceId"]   = DEVICE_ID;
  doc["mineId"]     = MINE_ID;
  doc["locationId"] = LOCATION_ID;
  doc["sensors"]["rfid"]["connected"] = true;
  doc["sensors"]["rfid"]["tagId"]     = uid;

  String body;
  serializeJson(doc, body);

  WiFiClientSecure client;
  client.setInsecure();
  HTTPClient http;
  if (http.begin(client, STRATAOPS_API_URL)) {
    http.addHeader("Content-Type", "application/json");
    http.addHeader("X-Device-Token", DEVICE_API_TOKEN);
    int code = http.POST(body);
    Serial.printf("[RFID %s] HTTP %d\\n", uid.c_str(), code);
    http.end();
  }
  delay(600);
}
`;
}

export function buildIrOnlySketch(params: {
  originUrl: string;
  mineId?: string;
  deviceId?: string;
  locationId?: string;
}): string {
  const apiUrl = normalizeEndpoint(params.originUrl);
  return `/*
 * StrataOps Standalone ESP32 + IR Presence Sensor (Loading / Crusher Point)
 * Libraries: ArduinoJson (Benoit Blanchon)
 */
#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <HTTPClient.h>
#include <ArduinoJson.h>

const char* WIFI_SSID         = "YOUR_MINE_WIFI_SSID";
const char* WIFI_PASSWORD     = "YOUR_MINE_WIFI_PASSWORD";
const char* STRATAOPS_API_URL = "${apiUrl}";
const char* DEVICE_API_TOKEN  = "PASTE_YOUR_IR_DEVICE_TOKEN";
const char* MINE_ID           = "${params.mineId || 'MINE-BCCPL'}";
const char* DEVICE_ID         = "${params.deviceId || 'BCCPL-IR-LZ01'}";
const char* LOCATION_ID       = "${params.locationId || 'LZ-01'}"; // LZ-01 (Loading) or CR-01 (Crusher)

#define IR_SENSOR_PIN 27
bool lastDetected = false;
unsigned long lastHeartbeatMs = 0;

void sendIrState(bool detected) {
  if (WiFi.status() != WL_CONNECTED) return;
  JsonDocument doc;
  doc["deviceId"]   = DEVICE_ID;
  doc["mineId"]     = MINE_ID;
  doc["locationId"] = LOCATION_ID;
  doc["sensors"]["ir"]["connected"] = true;
  doc["sensors"]["ir"]["detected"]  = detected;

  String body;
  serializeJson(doc, body);

  WiFiClientSecure client;
  client.setInsecure();
  HTTPClient http;
  if (http.begin(client, STRATAOPS_API_URL)) {
    http.addHeader("Content-Type", "application/json");
    http.addHeader("X-Device-Token", DEVICE_API_TOKEN);
    int code = http.POST(body);
    Serial.printf("[IR detected=%d] HTTP %d\\n", detected ? 1 : 0, code);
    http.end();
  }
}

void setup() {
  Serial.begin(115200);
  pinMode(IR_SENSOR_PIN, INPUT_PULLUP);
  WiFi.mode(WIFI_STA);
  WiFi.setAutoReconnect(true);
  WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
}

void loop() {
  bool detected = (digitalRead(IR_SENSOR_PIN) == LOW);
  if (detected != lastDetected || millis() - lastHeartbeatMs >= 8000) {
    lastDetected = detected;
    lastHeartbeatMs = millis();
    sendIrState(detected);
  }
  delay(150);
}
`;
}

export function buildHx711OnlySketch(params: {
  originUrl: string;
  mineId?: string;
  deviceId?: string;
  equipmentId?: string;
}): string {
  const apiUrl = normalizeEndpoint(params.originUrl);
  return `/*
 * StrataOps Standalone ESP32 + HX711 Load Cell Weighbridge Node (Direct Wi-Fi HTTPS)
 * Libraries: HX711 Arduino Library (Bogdan Necula), ArduinoJson (Benoit Blanchon)
 *
 * Calibration Procedure:
 *   1. Power on with empty scale -> setup() runs scale.tare().
 *   2. Place known calibration weight (e.g. 5.0 kg) on the load cell.
 *   3. Adjust CALIBRATION_FACTOR = raw_reading / known_weight_kg (or configure it in StrataOps UI).
 */
#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <HTTPClient.h>
#include <ArduinoJson.h>
#include "HX711.h"

const char* WIFI_SSID         = "YOUR_MINE_WIFI_SSID";
const char* WIFI_PASSWORD     = "YOUR_MINE_WIFI_PASSWORD";
const char* STRATAOPS_API_URL = "${apiUrl}";
const char* DEVICE_API_TOKEN  = "PASTE_YOUR_HX711_DEVICE_TOKEN";
const char* MINE_ID           = "${params.mineId || 'MINE-BCCPL'}";
const char* DEVICE_ID         = "${params.deviceId || 'BCCPL-HX711-DT201'}";
const char* EQUIPMENT_ID      = "${params.equipmentId || 'DT-201'}";

#define HX711_DOUT_PIN 16
#define HX711_SCK_PIN  4

float CALIBRATION_FACTOR = 2280.0f;
HX711 scale;
unsigned long lastSendMs = 0;

void setup() {
  Serial.begin(115200);
  scale.begin(HX711_DOUT_PIN, HX711_SCK_PIN);
  scale.set_scale(CALIBRATION_FACTOR);
  scale.tare();
  WiFi.mode(WIFI_STA);
  WiFi.setAutoReconnect(true);
  WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
}

void loop() {
  if (millis() - lastSendMs < 4000) return;
  lastSendMs = millis();
  if (WiFi.status() != WL_CONNECTED) return;

  JsonDocument doc;
  doc["deviceId"]    = DEVICE_ID;
  doc["mineId"]      = MINE_ID;
  doc["equipmentId"] = EQUIPMENT_ID;
  JsonObject lc      = doc["sensors"]["loadCell"].to<JsonObject>();

  if (scale.wait_ready_timeout(300)) {
    long raw = scale.read_average(5);
    float weightKg = max(0.0f, scale.get_units(5));
    lc["connected"] = true;
    lc["raw"]       = raw;
    lc["weightKg"]  = round(weightKg * 100.0f) / 100.0f;
    lc["tonnes"]    = round((weightKg / 1000.0f) * 1000.0f) / 1000.0f;
  } else {
    lc["connected"] = false;
  }

  String body;
  serializeJson(doc, body);

  WiFiClientSecure client;
  client.setInsecure();
  HTTPClient http;
  if (http.begin(client, STRATAOPS_API_URL)) {
    http.addHeader("Content-Type", "application/json");
    http.addHeader("X-Device-Token", DEVICE_API_TOKEN);
    int code = http.POST(body);
    Serial.printf("[HX711] HTTP %d\\n", code);
    http.end();
  }
}
`;
}

export function getFirmwareTemplate(
  type: FirmwareTemplateType,
  params: {
    originUrl: string;
    mineId?: string;
    deviceId?: string;
    equipmentId?: string;
    locationId?: string;
  }
): FirmwareSnippetMeta {
  switch (type) {
    case 'gps':
      return {
        type: 'gps',
        filename: 'strataops_esp32_gps.ino',
        title: 'GPS Module (NEO-6M / U-Blox)',
        description: 'Standalone Wi-Fi HTTPS GPS tracker sending live lat/lng, speed, heading, and satellite count.',
        libraries: ['TinyGPSPlus (Mikal Hart)', 'ArduinoJson (Benoit Blanchon)'],
        code: buildGpsOnlySketch(params),
      };
    case 'rfid':
      return {
        type: 'rfid',
        filename: 'strataops_esp32_rfid.ino',
        title: 'RFID Reader (MFRC522)',
        description: 'Standalone Wi-Fi HTTPS checkpoint scanner for loading benches (LZ-01) and crusher/dump points (CR-01).',
        libraries: ['MFRC522 (GithubCommunity)', 'ArduinoJson (Benoit Blanchon)'],
        code: buildRfidOnlySketch(params),
      };
    case 'ir':
      return {
        type: 'ir',
        filename: 'strataops_esp32_ir.ino',
        title: 'IR Presence Sensor',
        description: 'Standalone Wi-Fi HTTPS truck presence detector for loading faces and crusher hoppers.',
        libraries: ['ArduinoJson (Benoit Blanchon)'],
        code: buildIrOnlySketch(params),
      };
    case 'hx711':
      return {
        type: 'hx711',
        filename: 'strataops_esp32_hx711.ino',
        title: 'HX711 Load Cell',
        description: 'Standalone Wi-Fi HTTPS 24-bit load cell node transmitting raw, calibrated kg, and tonnes payload.',
        libraries: ['HX711 Arduino Library (Bogdan Necula)', 'ArduinoJson (Benoit Blanchon)'],
        code: buildHx711OnlySketch(params),
      };
    case 'combined':
    default:
      return {
        type: 'combined',
        filename: 'strataops_esp32_wifi_combined.ino',
        title: 'Combined All-Sensors Wi-Fi Node',
        description:
          'Production Arduino IDE sketch reading GPS + MFRC522 RFID + IR + HX711 over Wi-Fi HTTPS with auto-reconnect and offline retry queue.',
        libraries: [
          'ArduinoJson (Benoit Blanchon) v7+',
          'MFRC522 (GithubCommunity)',
          'HX711 Arduino Library (Bogdan Necula)',
          'TinyGPSPlus (Mikal Hart)',
        ],
        code: buildCombinedWifiSketch(params),
      };
  }
}
