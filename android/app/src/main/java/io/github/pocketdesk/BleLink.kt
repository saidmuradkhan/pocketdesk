package io.github.pocketdesk

import android.annotation.SuppressLint
import android.bluetooth.BluetoothDevice
import android.bluetooth.BluetoothGatt
import android.bluetooth.BluetoothGattCharacteristic
import android.bluetooth.BluetoothGattDescriptor
import android.bluetooth.BluetoothGattServer
import android.bluetooth.BluetoothGattServerCallback
import android.bluetooth.BluetoothGattService
import android.bluetooth.BluetoothManager
import android.bluetooth.BluetoothProfile
import android.bluetooth.le.AdvertiseCallback
import android.bluetooth.le.AdvertiseData
import android.bluetooth.le.AdvertiseSettings
import android.content.Context
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.ParcelUuid
import java.io.ByteArrayOutputStream
import java.nio.ByteBuffer
import java.security.MessageDigest
import java.util.UUID
import org.json.JSONObject

/**
 * PocketDesk over Bluetooth LE. The phone is the peripheral: it advertises a service whose UUID
 * comes from the pairing code (SHA-256, the same room id the relay uses), and the PocketDesk app on
 * the PC connects to it. The page seals every message with the pairing code's AES-GCM key before
 * it gets here, so this class only moves opaque text and the link needs no Bluetooth pairing.
 *
 * Packets: 1 header byte (1 = more follow, 0 = last) + a piece of the message.
 * States sent to the page: "waiting" (advertising), "online" (PC connected), "error" (+ text).
 */
@SuppressLint("MissingPermission") // MainActivity asks for the Bluetooth permissions before start()
class BleLink(private val ctx: Context, private val service: UUID, private val onEvent: (JSONObject) -> Unit) {
    companion object {
        val RX: UUID = UUID.fromString("b7a1c0de-0001-4d50-8000-706f636b6574") // PC writes
        val TX: UUID = UUID.fromString("b7a1c0de-0002-4d50-8000-706f636b6574") // phone notifies
        val CCC: UUID = UUID.fromString("00002902-0000-1000-8000-00805f9b34fb")

        fun serviceUuid(token: String): UUID {
            val h = MessageDigest.getInstance("SHA-256").digest("pocketdesk/room/v1/$token".toByteArray(Charsets.UTF_8))
            val b = ByteBuffer.wrap(h, 0, 16)
            return UUID(b.long, b.long)
        }
    }

    private val manager = ctx.getSystemService(BluetoothManager::class.java)
    private val main = Handler(Looper.getMainLooper())
    private var server: BluetoothGattServer? = null
    private var tx: BluetoothGattCharacteristic? = null
    private var central: BluetoothDevice? = null
    private var subscribed = false
    private var mtu = 23
    private val outQ = ArrayDeque<ByteArray>()
    private var sending = false
    private val incoming = ByteArrayOutputStream()
    private val prepared = ByteArrayOutputStream()
    private var advertising = false

    /** Current state for the page: "waiting", "online" or "error". */
    @Volatile var state = "waiting"
        private set
    @Volatile var error = ""
        private set

    private fun emit(state: String, text: String = "") {
        this.state = state
        this.error = text
        onEvent(JSONObject().put("state", state).put("text", text))
    }

    /** Progress for the screen ("the computer connected…"); the connection page ignores it. */
    private fun info(text: String) {
        onEvent(JSONObject().put("info", text))
    }

    fun start() {
        val adapter = manager?.adapter
        when {
            adapter == null -> return emit("error", "This phone has no Bluetooth")
            !adapter.isEnabled -> return emit("error", "Bluetooth is off on the phone")
            adapter.bluetoothLeAdvertiser == null -> return emit("error", "This phone can't be found over Bluetooth LE")
        }
        val gatt = manager.openGattServer(ctx, callback) ?: return emit("error", "Bluetooth isn't available right now")
        server = gatt
        val svc = BluetoothGattService(service, BluetoothGattService.SERVICE_TYPE_PRIMARY)
        val rx = BluetoothGattCharacteristic(
            RX,
            BluetoothGattCharacteristic.PROPERTY_WRITE or BluetoothGattCharacteristic.PROPERTY_WRITE_NO_RESPONSE,
            BluetoothGattCharacteristic.PERMISSION_WRITE,
        )
        val t = BluetoothGattCharacteristic(TX, BluetoothGattCharacteristic.PROPERTY_NOTIFY, 0)
        t.addDescriptor(
            BluetoothGattDescriptor(CCC, BluetoothGattDescriptor.PERMISSION_READ or BluetoothGattDescriptor.PERMISSION_WRITE),
        )
        svc.addCharacteristic(rx)
        svc.addCharacteristic(t)
        tx = t
        gatt.addService(svc) // advertising starts in onServiceAdded
        emit("waiting")
    }

    fun stop() {
        main.removeCallbacksAndMessages(null)
        stopAdvertising()
        runCatching { central?.let { server?.cancelConnection(it) } }
        runCatching { server?.close() }
        server = null
        central = null
        subscribed = false
        synchronized(outQ) {
            outQ.clear()
            sending = false
        }
    }

    // ------------------------------------------------------------ advertising
    private val advCallback = object : AdvertiseCallback() {
        override fun onStartFailure(errorCode: Int) {
            // Already advertising with this callback: that's fine, keep going.
            if (errorCode == ADVERTISE_FAILED_ALREADY_STARTED) return
            advertising = false
            val why = when (errorCode) {
                ADVERTISE_FAILED_DATA_TOO_LARGE -> "the advertisement is too large"
                ADVERTISE_FAILED_TOO_MANY_ADVERTISERS -> "too many apps are advertising over Bluetooth"
                ADVERTISE_FAILED_FEATURE_UNSUPPORTED -> "this phone can't advertise over Bluetooth LE"
                else -> "Bluetooth error $errorCode"
            }
            emit("error", "Couldn't make the phone visible over Bluetooth: $why")
        }
    }

    private fun startAdvertising() {
        if (advertising) return
        val adv = manager?.adapter?.bluetoothLeAdvertiser ?: return
        val settings = AdvertiseSettings.Builder()
            .setAdvertiseMode(AdvertiseSettings.ADVERTISE_MODE_LOW_LATENCY)
            .setTxPowerLevel(AdvertiseSettings.ADVERTISE_TX_POWER_MEDIUM)
            .setConnectable(true)
            .setTimeout(0)
            .build()
        // The 128-bit service UUID alone fits in the 31-byte packet; the device name would not.
        val data = AdvertiseData.Builder().addServiceUuid(ParcelUuid(service)).setIncludeDeviceName(false).build()
        advertising = true
        adv.startAdvertising(settings, data, advCallback)
    }

    private fun stopAdvertising() {
        if (!advertising) return
        advertising = false
        runCatching { manager?.adapter?.bluetoothLeAdvertiser?.stopAdvertising(advCallback) }
    }

    // ------------------------------------------------------------ sending (page → PC)
    fun send(payload: String) {
        val bytes = payload.toByteArray(Charsets.UTF_8)
        synchronized(outQ) {
            val room = maxOf(20, mtu - 3) - 1
            var i = 0
            while (i < bytes.size) {
                val end = minOf(bytes.size, i + room)
                val pkt = ByteArray(end - i + 1)
                pkt[0] = if (end < bytes.size) 1 else 0
                System.arraycopy(bytes, i, pkt, 1, end - i)
                outQ.addLast(pkt)
                i = end
            }
        }
        pump()
    }

    /** Notifications go one at a time: the next one after onNotificationSent. */
    @Suppress("DEPRECATION") // the pre-Android 13 notify API
    private fun pump() {
        val dev = central ?: return
        val gatt = server ?: return
        val ch = tx ?: return
        val pkt = synchronized(outQ) {
            if (sending || !subscribed) return
            val next = outQ.removeFirstOrNull() ?: return
            sending = true
            next
        }
        val ok = if (Build.VERSION.SDK_INT >= 33) {
            gatt.notifyCharacteristicChanged(dev, ch, false, pkt) == BluetoothGatt.GATT_SUCCESS
        } else {
            ch.setValue(pkt)
            gatt.notifyCharacteristicChanged(dev, ch, false)
        }
        if (!ok) {
            // The stack is busy: put it back and try again shortly.
            synchronized(outQ) {
                outQ.addFirst(pkt)
                sending = false
            }
            main.postDelayed({ pump() }, 15)
        }
    }

    // ------------------------------------------------------------ receiving (PC → page)
    private fun onPacket(bytes: ByteArray) {
        if (bytes.isEmpty()) return
        synchronized(incoming) {
            incoming.write(bytes, 1, bytes.size - 1)
            if (bytes[0].toInt() == 0) {
                val text = String(incoming.toByteArray(), Charsets.UTF_8)
                incoming.reset()
                onEvent(JSONObject().put("data", text))
            }
        }
    }

    private val callback = object : BluetoothGattServerCallback() {
        override fun onServiceAdded(status: Int, svc: BluetoothGattService) {
            if (status == BluetoothGatt.GATT_SUCCESS) startAdvertising()
            else emit("error", "Couldn't set up Bluetooth (status $status)")
        }

        override fun onConnectionStateChange(device: BluetoothDevice, status: Int, newState: Int) {
            if (newState == BluetoothProfile.STATE_CONNECTED) {
                if (central == null) {
                    central = device
                    info("The computer connected, setting up…")
                }
            } else if (newState == BluetoothProfile.STATE_DISCONNECTED && device == central) {
                central = null
                subscribed = false
                mtu = 23
                synchronized(outQ) {
                    outQ.clear()
                    sending = false
                }
                synchronized(incoming) { incoming.reset() }
                emit("waiting")
                info("The computer disconnected (status $status). Waiting for it to try again…")
                // Advertising keeps running until a PC subscribes; restart it only if it was stopped.
                startAdvertising()
            }
        }

        override fun onMtuChanged(device: BluetoothDevice, mtu: Int) {
            if (device == central) this@BleLink.mtu = mtu
        }

        override fun onCharacteristicWriteRequest(
            device: BluetoothDevice,
            requestId: Int,
            characteristic: BluetoothGattCharacteristic,
            preparedWrite: Boolean,
            responseNeeded: Boolean,
            offset: Int,
            value: ByteArray?,
        ) {
            val ok = characteristic.uuid == RX && device == central
            if (ok && value != null) {
                if (preparedWrite) synchronized(prepared) { prepared.write(value) } else onPacket(value)
            }
            if (responseNeeded) {
                server?.sendResponse(
                    device,
                    requestId,
                    if (ok) BluetoothGatt.GATT_SUCCESS else BluetoothGatt.GATT_WRITE_NOT_PERMITTED,
                    offset,
                    value,
                )
            }
        }

        // Long writes (longer than the MTU) arrive in pieces and are committed here.
        override fun onExecuteWrite(device: BluetoothDevice, requestId: Int, execute: Boolean) {
            val bytes = synchronized(prepared) {
                val b = prepared.toByteArray()
                prepared.reset()
                b
            }
            if (execute) onPacket(bytes)
            server?.sendResponse(device, requestId, BluetoothGatt.GATT_SUCCESS, 0, null)
        }

        override fun onDescriptorWriteRequest(
            device: BluetoothDevice,
            requestId: Int,
            descriptor: BluetoothGattDescriptor,
            preparedWrite: Boolean,
            responseNeeded: Boolean,
            offset: Int,
            value: ByteArray?,
        ) {
            if (descriptor.uuid == CCC && device == central) {
                subscribed = value != null && value.contentEquals(BluetoothGattDescriptor.ENABLE_NOTIFICATION_VALUE)
                if (subscribed) {
                    stopAdvertising() // one PC at a time
                    emit("online")
                    pump()
                }
            }
            if (responseNeeded) server?.sendResponse(device, requestId, BluetoothGatt.GATT_SUCCESS, offset, value)
        }

        override fun onNotificationSent(device: BluetoothDevice, status: Int) {
            synchronized(outQ) { sending = false }
            pump()
        }
    }
}
