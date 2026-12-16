package com.jollibhauz.api.config;

import java.util.Map;
import org.springframework.http.ResponseEntity;
import org.springframework.http.converter.HttpMessageNotReadableException;
import org.springframework.web.bind.MethodArgumentNotValidException;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.RestControllerAdvice;
import org.springframework.web.server.ResponseStatusException;
import tools.jackson.databind.DatabindException;

@RestControllerAdvice
public class ApiExceptionHandler {
    @ExceptionHandler(MethodArgumentNotValidException.class)
    public ResponseEntity<Map<String, String>> handleValidation(MethodArgumentNotValidException exception) {
        var field = exception.getBindingResult().getFieldError();
        if (field == null) return ResponseEntity.badRequest().body(Map.of("message", "Check the submitted values."));
        String message = "paidDate".equals(field.getField()) ? "Enter a payment date."
                : field.getField() + " " + field.getDefaultMessage() + ".";
        return ResponseEntity.badRequest().body(Map.of("message", message, "field", field.getField()));
    }

    @ExceptionHandler(HttpMessageNotReadableException.class)
    public ResponseEntity<Map<String, String>> handleUnreadableBody(HttpMessageNotReadableException exception) {
        if (exception.getCause() instanceof DatabindException cause) {
            for (var field : cause.getPath()) {
                if ("paidDate".equals(field.getPropertyName())) {
                    return ResponseEntity.badRequest().body(Map.of("message", "Enter a valid payment date.", "field", "paidDate"));
                }
                if ("coverageMonth".equals(field.getPropertyName())) {
                    return ResponseEntity.badRequest().body(Map.of("message", "Enter a valid billing coverage date.", "field", "coverageMonth"));
                }
            }
        }
        return ResponseEntity.badRequest().body(Map.of("message", "Check the format of the submitted values."));
    }

    @ExceptionHandler(ResponseStatusException.class)
    public ResponseEntity<Map<String, String>> handleResponseStatusException(
            ResponseStatusException exception) {
        String message = exception.getReason();
        if (message == null || message.isBlank()) {
            message = exception.getStatusCode().toString();
        }
        return ResponseEntity.status(exception.getStatusCode())
                .body(Map.of("message", message));
    }
}
