package com.loadsense.core.service;

import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.loadsense.core.dto.ApiDtos.AuthRoleInput;
import com.loadsense.core.dto.ApiDtos.AuthRoleMasked;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;

import javax.crypto.Cipher;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.SecretKeySpec;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.util.Base64;
import java.util.List;

/** AES-256-GCM Secret Vault for GitHub PAT and RBAC test credentials (never exposed in plain text via DTOs). */
@Service
public class SecretVaultService {
    private static final int IV_LEN = 12;
    private static final int TAG_BITS = 128;

    private final SecretKey key;
    private final SecureRandom random = new SecureRandom();
    private final ObjectMapper json;

    public SecretVaultService(@Value("${loadsense.jwt.secret:local-development-secret-key-loadsense-12345}") String masterSecret,
                              ObjectMapper json) {
        this.json = json;
        try {
            byte[] digest = MessageDigest.getInstance("SHA-256")
                .digest(masterSecret.getBytes(StandardCharsets.UTF_8));
            this.key = new SecretKeySpec(digest, "AES");
        } catch (Exception e) {
            throw new IllegalStateException("Cannot initialize SecretVaultService", e);
        }
    }

    public String encryptString(String plainText) {
        if (plainText == null || plainText.isBlank()) return null;
        try {
            byte[] iv = new byte[IV_LEN];
            random.nextBytes(iv);
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.ENCRYPT_MODE, key, new GCMParameterSpec(TAG_BITS, iv));
            byte[] encrypted = cipher.doFinal(plainText.getBytes(StandardCharsets.UTF_8));
            ByteBuffer bb = ByteBuffer.allocate(IV_LEN + encrypted.length);
            bb.put(iv).put(encrypted);
            return Base64.getEncoder().encodeToString(bb.array());
        } catch (Exception e) {
            throw new IllegalStateException("Secret encryption failed", e);
        }
    }

    public String decryptString(String cipherText) {
        if (cipherText == null || cipherText.isBlank()) return null;
        try {
            byte[] raw = Base64.getDecoder().decode(cipherText);
            if (raw.length <= IV_LEN) return null;
            byte[] iv = new byte[IV_LEN];
            byte[] enc = new byte[raw.length - IV_LEN];
            System.arraycopy(raw, 0, iv, 0, IV_LEN);
            System.arraycopy(raw, IV_LEN, enc, 0, enc.length);
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.DECRYPT_MODE, key, new GCMParameterSpec(TAG_BITS, iv));
            return new String(cipher.doFinal(enc), StandardCharsets.UTF_8);
        } catch (Exception e) {
            return null;
        }
    }

    public String encryptAuthRoles(List<AuthRoleInput> roles) {
        if (roles == null || roles.isEmpty()) return null;
        try {
            return encryptString(json.writeValueAsString(roles));
        } catch (Exception e) {
            throw new IllegalStateException("Cannot serialize RBAC roles", e);
        }
    }

    public List<AuthRoleInput> decryptAuthRoles(String encrypted) {
        String raw = decryptString(encrypted);
        if (raw == null || raw.isBlank()) return List.of();
        try {
            return json.readValue(raw, new TypeReference<List<AuthRoleInput>>() {});
        } catch (Exception e) {
            return List.of();
        }
    }

    public List<AuthRoleMasked> maskAuthRoles(String encrypted) {
        return decryptAuthRoles(encrypted).stream()
            .map(r -> new AuthRoleMasked(
                r.roleName(),
                r.loginUrl(),
                maskUsername(r.username()),
                r.password() != null && !r.password().isBlank()
            ))
            .toList();
    }

    private String maskUsername(String username) {
        if (username == null || username.isBlank()) return "";
        String u = username.trim();
        if (u.length() <= 3) return "***";
        return u.substring(0, 2) + "***" + (u.contains("@") ? u.substring(u.indexOf('@')) : "");
    }
}
