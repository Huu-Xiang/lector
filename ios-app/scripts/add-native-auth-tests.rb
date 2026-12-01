require 'xcodeproj'
path = File.expand_path('../ios/App/App.xcodeproj', __dir__)
project = Xcodeproj::Project.open(path)
app = project.targets.find { |t| t.name == 'App' }
tests = project.targets.find { |t| t.name == 'AppTests' }
unless tests
  tests = project.new_target(:unit_test_bundle, 'AppTests', :ios, '17.0')
  tests.add_dependency(app)
  group = project.main_group.new_group('AppTests', 'AppTests')
  tests.add_file_references([group.new_file('NativeCredentialTests.swift')])
  tests.build_configurations.each do |config|
    settings = config.build_settings
    settings['PRODUCT_NAME'] = '$(TARGET_NAME)'
    settings['PRODUCT_MODULE_NAME'] = 'AppTests'
    settings['PRODUCT_BUNDLE_IDENTIFIER'] = 'app.readfox.ios.AppTests'
    settings['GENERATE_INFOPLIST_FILE'] = 'YES'
    settings['SWIFT_VERSION'] = '5.0'
    settings['TEST_HOST'] = '$(BUILT_PRODUCTS_DIR)/App.app/$(BUNDLE_EXECUTABLE_FOLDER_PATH)/App'
    settings['BUNDLE_LOADER'] = '$(TEST_HOST)'
  end
end
tests.build_configurations.each do |config|
  config.base_configuration_reference = app.build_configurations.find { |c| c.name == config.name }.base_configuration_reference
  config.build_settings['PRODUCT_NAME'] = '$(TARGET_NAME)'
  config.build_settings['PRODUCT_MODULE_NAME'] = 'AppTests'
  config.build_settings['LD_RUNPATH_SEARCH_PATHS'] = ['$(inherited)', '@executable_path/Frameworks', '@loader_path/Frameworks']
end
project.save
scheme_path = File.join(path, 'xcshareddata/xcschemes/App.xcscheme')
scheme = Xcodeproj::XCScheme.new(scheme_path)
unless scheme.test_action.testables.any? { |t| t.buildable_references.any? { |r| r.xml_element.attributes['BlueprintIdentifier'] == tests.uuid } }
  scheme.add_test_target(tests)
end
scheme.save_as(path, 'App', true)
